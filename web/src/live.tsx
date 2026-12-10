import { useEffect, useRef, useState } from 'react';
import { AudioLines, Mic, MicOff, X } from 'lucide-react';
import { api } from './api';
import { IconButton, RowButton } from './components/controls';
import { Avatar } from './components/identity';
import { Menu } from './components/menu';
import { Orb, type OrbState } from './components/orb';

type Agent = { id: string; name: string; busy?: boolean };

function useMedia(query: string) {
    const [matches, setMatches] = useState(() => matchMedia(query).matches);
    useEffect(() => {
        const list = matchMedia(query);
        const change = () => setMatches(list.matches);
        list.addEventListener('change', change);
        return () => list.removeEventListener('change', change);
    }, [query]);
    return matches;
}

// Starts a live conversation: straight away with the only agent, or through a picker
export function LiveButton({ agents, start }: { agents: Agent[]; start: (agent: Agent) => void }) {
    const icon = <AudioLines />;
    if (agents.length === 1)
        return (
            <IconButton
                title={`Talk with ${agents[0].name}`}
                tone="primary"
                className="rounded-full"
                onClick={() => start(agents[0])}
            >
                {icon}
            </IconButton>
        );
    return (
        <Menu
            label="Talk with an agent"
            above
            trigger={(props) => (
                <IconButton title="Talk with an agent" tone="primary" className="rounded-full" {...props}>
                    {icon}
                </IconButton>
            )}
        >
            {(close) =>
                agents.map((agent) => (
                    <RowButton
                        key={agent.id}
                        disabled={agent.busy}
                        className="disabled:opacity-45"
                        onClick={() => {
                            close();
                            start(agent);
                        }}
                    >
                        <Avatar small agent name={agent.name} />
                        <span className="truncate">{agent.name}</span>
                        {agent.busy && <small className="ms-auto text-muted">Working</small>}
                    </RowButton>
                ))
            }
        </Menu>
    );
}

// The dark space the orb floats in
const space = 'bg-[radial-gradient(ellipse_at_center,#11131c_0%,#06070a_70%)]';

const statusText: Record<OrbState, string> = {
    connecting: 'Connecting…',
    listening: 'Listening',
    working: 'Working on it',
    muted: 'Muted',
    ending: 'Ending…',
};

// Loudness of a stream, read on demand, from 0 to 1
function meter(context: AudioContext, stream: MediaStream) {
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    return () => {
        analyser.getFloatTimeDomainData(samples);
        return Math.min(1, Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length) * 5);
    };
}

// A full-duplex voice conversation with one agent: full screen on phones, and in place of the
// composer on wider screens
export function LiveCall({ thread, agent, end }: { thread: string; agent: Agent; end: () => void }) {
    const [state, setState] = useState<OrbState>('connecting'),
        [muted, setMuted] = useState(false),
        [error, setError] = useState('');
    const mobile = !useMedia('(min-width:761px)');
    const still = useMedia('(prefers-reduced-motion: reduce)');
    const canvas = useRef<HTMLCanvasElement>(null);
    const levels = useRef<Record<'mic' | 'voice', () => number>>({ mic: () => 0, voice: () => 0 });
    const session = useRef<{ hangUp: () => Promise<void>; mic?: MediaStreamTrack }>(null);
    // A failed call dims the orb, as muting does
    const shown = error || (muted && state !== 'ending' && state !== 'connecting') ? 'muted' : state;

    useEffect(() => {
        let call = '',
            over = false;
        const peer = new RTCPeerConnection();
        const context = new AudioContext();
        const speaker = new Audio();
        speaker.autoplay = true;
        let microphone: MediaStream | undefined;
        const release = () => {
            peer.close();
            microphone?.getTracks().forEach((track) => track.stop());
            speaker.srcObject = null;
            context.close();
        };
        const hangUp = async () => {
            if (over) return;
            over = true;
            setState('ending');
            microphone?.getTracks().forEach((track) => track.stop());
            if (call) await api('voice.end', { call }).catch(() => {});
            release();
            end();
        };
        session.current = { hangUp };
        (async () => {
            microphone = await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true },
            });
            const track = microphone.getAudioTracks()[0];
            session.current = { hangUp, mic: track };
            peer.addTrack(track, microphone);
            levels.current.mic = meter(context, microphone);
            peer.ontrack = (e) => {
                speaker.srcObject = e.streams[0];
                levels.current.voice = meter(context, e.streams[0]);
            };
            const events = peer.createDataChannel('oai-events');
            events.onmessage = (e) => {
                const event = JSON.parse(e.data);
                if (event.type === 'session.started' || event.type === 'session.output_transcript.delta')
                    setState('listening');
                else if (event.type === 'session.delegation.created') setState('working');
                else if (event.type === 'session.closed') hangUp();
            };
            peer.onconnectionstatechange = () => {
                if (['failed', 'closed'].includes(peer.connectionState)) hangUp();
            };
            await peer.setLocalDescription(await peer.createOffer());
            // The offer carries its network candidates, so wait for them to be gathered
            await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, 3000);
                peer.onicegatheringstatechange = () => {
                    if (peer.iceGatheringState === 'complete') {
                        clearTimeout(timer);
                        resolve();
                    }
                };
            });
            if (over) return;
            const started = await api('voice.start', {
                thread,
                agent: agent.id,
                offer: peer.localDescription!.sdp,
            });
            call = started.call;
            if (over) return api('voice.end', { call }).catch(() => {});
            await peer.setRemoteDescription({ type: 'answer', sdp: started.answer });
        })().catch((e) => {
            setError(
                e.name === 'NotAllowedError'
                    ? 'Allow microphone access to talk with ' + agent.name + '.'
                    : e.message,
            );
            over = true;
            release();
        });
        return () => {
            if (!over) hangUp();
        };
    }, [thread, agent.id]);

    useEffect(() => {
        if (session.current?.mic) session.current.mic.enabled = !muted;
    }, [muted, state]);

    const orb = useRef<Orb>(null),
        silenced = useRef(muted);
    silenced.current = muted;
    useEffect(() => {
        if (!canvas.current) return;
        // A small orb needs fewer particles to read as a shell rather than a blur
        const sphere = new Orb(canvas.current, still, mobile ? 720 : 280);
        sphere.state = shown;
        orb.current = sphere;
        let frame = 0;
        const feed = () => {
            sphere.levels(silenced.current ? 0 : levels.current.mic(), levels.current.voice());
            frame = requestAnimationFrame(feed);
        };
        sphere.start();
        if (!still) feed();
        return () => {
            cancelAnimationFrame(frame);
            sphere.destroy();
        };
    }, [mobile, still]);
    useEffect(() => {
        if (orb.current) orb.current.state = shown;
    }, [shown]);

    const status = error || statusText[shown];
    // The controls keep one shape at both sizes, so the call reads the same on every screen
    const round = `rounded-full ${mobile ? 'size-14! [&>svg]:size-6' : 'size-10! [&>svg]:size-[18px]'}`;
    const controls = (
        <>
            {!error && (
                <IconButton
                    title={muted ? 'Unmute' : 'Mute'}
                    aria-pressed={muted}
                    className={`${round} bg-white/8`}
                    onClick={() => setMuted(!muted)}
                >
                    {muted ? <MicOff /> : <Mic />}
                </IconButton>
            )}
            <IconButton
                title="End conversation"
                className={`${round} bg-danger/20 text-danger! hover:bg-danger/30`}
                onClick={() => (error ? end() : session.current?.hangUp())}
            >
                <X />
            </IconButton>
        </>
    );
    const label = `Live conversation with ${agent.name}`;
    if (mobile)
        return (
            <div
                role="dialog"
                aria-label={label}
                className={`fixed inset-0 z-40 flex flex-col items-center text-ink ${space}`}
            >
                <header className="safe-x mt-[max(env(safe-area-inset-top),1.5rem)] grid justify-items-center gap-1 pt-4 text-center">
                    <strong className="text-base font-semibold">{agent.name}</strong>
                    <span role="status" className={`text-[13px] ${error ? 'text-danger' : 'text-muted'}`}>
                        {status}
                    </span>
                </header>
                <div className="relative min-h-0 w-full flex-1">
                    <canvas ref={canvas} className="absolute inset-0 size-full" aria-hidden />
                </div>
                <div className="safe-bottom flex gap-10 pb-[max(env(safe-area-inset-bottom),2rem)]">
                    {controls}
                </div>
            </div>
        );
    // An island in the composer's place, so it never covers the conversation above it
    return (
        <div data-composer="" className="safe-x safe-bottom pt-1 [--bottom-gap:clamp(.75rem,2vh,1.5rem)]">
            <div
                role="group"
                aria-label={label}
                className={`mx-auto flex w-fit max-w-full items-center gap-3 rounded-full border border-white/10 py-2 ps-2 pe-2.5 text-ink shadow-panel ${space}`}
            >
                <div className="relative size-12 shrink-0">
                    {/* The orb's glow spills past its slot and fades out before the island's edge */}
                    <canvas
                        ref={canvas}
                        aria-hidden
                        className="absolute -top-3 -left-3 size-18 [mask-image:radial-gradient(closest-side,#000_72%,transparent)]"
                    />
                </div>
                <div className={`grid min-w-0 text-[13px] leading-tight ${error ? 'w-64' : 'w-40'}`}>
                    <strong className="truncate font-semibold">{agent.name}</strong>
                    <span role="status" className={error ? 'text-danger' : 'truncate text-muted'}>
                        {status}
                    </span>
                </div>
                <div className="flex gap-2">{controls}</div>
            </div>
        </div>
    );
}
