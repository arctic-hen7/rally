import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { insertDraft } from './drafts';

// Recordings are kept in IndexedDB from the first second until their text reaches the
// draft they belong to, so a failed upload, a reload or a crash never loses what was said
export type Recording = {
    id: string;
    draft: string;
    // Where in the draft the text goes
    at: number;
    started: number;
    samples: number;
    error?: string;
};

const RATE = 16000;

let database: Promise<IDBDatabase> | undefined;
function db() {
    database ??= new Promise((resolve, reject) => {
        const open = indexedDB.open('rally-dictation', 1);
        open.onupgradeneeded = () => {
            open.result.createObjectStore('recordings', { keyPath: 'id' });
            open.result
                .createObjectStore('chunks', { autoIncrement: true })
                .createIndex('recording', 'recording');
        };
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
    });
    return database;
}
async function store(name: 'recordings' | 'chunks', mode: IDBTransactionMode = 'readonly') {
    return (await db()).transaction(name, mode).objectStore(name);
}
function done<T>(request: IDBRequest<T>) {
    return new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}
const save = async (recording: Recording) => done((await store('recordings', 'readwrite')).put(recording));

async function audio(recording: Recording) {
    const chunks: { data: ArrayBuffer }[] = await done(
        (await store('chunks')).index('recording').getAll(recording.id),
    );
    const length = chunks.reduce((sum, chunk) => sum + chunk.data.byteLength, 0);
    const header = new DataView(new ArrayBuffer(44));
    const text = (at: number, value: string) =>
        [...value].forEach((c, i) => header.setUint8(at + i, c.charCodeAt(0)));
    text(0, 'RIFF');
    header.setUint32(4, 36 + length, true);
    text(8, 'WAVEfmt ');
    header.setUint32(16, 16, true);
    header.setUint16(20, 1, true);
    header.setUint16(22, 1, true);
    header.setUint32(24, RATE, true);
    header.setUint32(28, RATE * 2, true);
    header.setUint16(32, 2, true);
    header.setUint16(34, 16, true);
    text(36, 'data');
    header.setUint32(40, length, true);
    return new Blob([header, ...chunks.map((chunk) => chunk.data)], { type: 'audio/wav' });
}

async function remove(recording: Recording) {
    await done((await store('recordings', 'readwrite')).delete(recording.id));
    const chunks = await store('chunks', 'readwrite');
    const cursor = chunks.index('recording').openKeyCursor(recording.id);
    await new Promise((resolve, reject) => {
        cursor.onsuccess = () => {
            if (!cursor.result) return resolve(undefined);
            chunks.delete(cursor.result.primaryKey);
            cursor.result.continue();
        };
        cursor.onerror = () => reject(cursor.error);
    });
}

// Recordings with a transcription under way, which every composer on the page shares
const working = new Set<string>();
const listeners = new Set<() => void>();
let revision = 0;
function changed() {
    revision++;
    listeners.forEach((listener) => listener());
}

async function upload(recording: Recording) {
    const body = await audio(recording);
    const send = () =>
        fetch('/api/dictation', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body });
    // A dropped connection is worth one more try before asking the person
    const response = await send().catch(send);
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || response.statusText);
    return result.text as string;
}

export async function transcribe(recording: Recording) {
    working.add(recording.id);
    changed();
    try {
        const text = await upload(recording);
        if (text.trim()) insertDraft(recording.draft, recording.at, text.trim());
        await remove(recording);
    } catch (e: any) {
        await save({ ...recording, error: e.message });
    } finally {
        working.delete(recording.id);
        changed();
    }
}

export async function download(recording: Recording) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await audio(recording));
    link.download = `Dictation ${new Date(recording.started).toLocaleString()}.wav`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export async function drop(recording: Recording) {
    await remove(recording);
    changed();
}

// Collects the microphone as 16 kHz PCM, averaging the device rate down to it
const tap = `registerProcessor('rally-tap', class extends AudioWorkletProcessor {
    process(inputs) { const channel = inputs[0][0]; if (channel) this.port.postMessage(channel.slice(0)); return true; }
});`;

class Recorder {
    level = 0;
    private pending: number[] = [];
    private sum = 0;
    private count = 0;
    private position = 0;
    private writes: Promise<unknown> = Promise.resolve();

    private constructor(
        readonly recording: Recording,
        private stream: MediaStream,
        private context: AudioContext,
    ) {}

    static async start(draft: string, at: number) {
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
        });
        const context = new AudioContext();
        const module = URL.createObjectURL(new Blob([tap], { type: 'text/javascript' }));
        try {
            await context.audioWorklet.addModule(module);
        } catch (e) {
            stream.getTracks().forEach((track) => track.stop());
            context.close();
            throw e;
        } finally {
            URL.revokeObjectURL(module);
        }
        const recording: Recording = { id: crypto.randomUUID(), draft, at, started: Date.now(), samples: 0 };
        await save(recording);
        const recorder = new Recorder(recording, stream, context);
        const node = new AudioWorkletNode(context, 'rally-tap');
        node.port.onmessage = (e) => recorder.take(e.data);
        context.createMediaStreamSource(stream).connect(node);
        return recorder;
    }

    private take(input: Float32Array) {
        const step = this.context.sampleRate / RATE;
        let energy = 0;
        for (const value of input) {
            energy += value * value;
            this.sum += value;
            this.count++;
            if (++this.position >= step) {
                this.position -= step;
                this.pending.push(this.sum / this.count);
                this.sum = this.count = 0;
            }
        }
        this.level = Math.min(1, Math.sqrt(energy / input.length) * 6);
        if (this.pending.length >= RATE) this.flush();
    }

    private flush() {
        const samples = Int16Array.from(this.pending, (v) => Math.max(-1, Math.min(1, v)) * 0x7fff);
        this.pending = [];
        this.recording.samples += samples.length;
        const recording = { ...this.recording };
        this.writes = this.writes.then(async () => {
            await done(
                (await store('chunks', 'readwrite')).add({ recording: recording.id, data: samples.buffer }),
            );
            await save(recording);
        });
    }

    async stop() {
        this.stream.getTracks().forEach((track) => track.stop());
        await this.context.close();
        this.flush();
        await this.writes;
        return this.recording;
    }
}

export type Phase = 'idle' | 'recording' | 'transcribing';

// Dictation into one draft: the microphone's state, and any recordings still waiting on their text
export function useDictation(draft: string, caret: () => number) {
    const [phase, setPhase] = useState<Phase>('idle'),
        [error, setError] = useState(''),
        [waiting, setWaiting] = useState<Recording[]>([]);
    const recorder = useRef<Recorder | null>(null);
    // The recording the microphone itself is handling, which only becomes a notice if it fails
    const own = useRef('');
    const version = useSyncExternalStore(
        (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        () => revision,
    );
    useEffect(() => {
        let live = true;
        store('recordings')
            .then((recordings) => done(recordings.getAll()))
            .then((all: Recording[]) => {
                if (live)
                    setWaiting(
                        all
                            .filter((r) => r.draft === draft && (r.id !== own.current || r.error))
                            .sort((a, b) => a.started - b.started),
                    );
            })
            .catch(() => {});
        return () => {
            live = false;
        };
    }, [draft, version]);
    // Leaving mid-sentence still delivers what was said to this draft
    useEffect(
        () => () => {
            const current = recorder.current;
            recorder.current = null;
            current?.stop().then(transcribe);
        },
        [draft],
    );
    async function toggle() {
        setError('');
        if (phase === 'transcribing') return;
        if (phase === 'idle') {
            try {
                recorder.current = await Recorder.start(draft, caret());
                own.current = recorder.current.recording.id;
                setPhase('recording');
            } catch (e: any) {
                setError(e.name === 'NotAllowedError' ? 'Allow microphone access to dictate.' : e.message);
            }
            return;
        }
        const current = recorder.current!;
        recorder.current = null;
        setPhase('transcribing');
        await transcribe(await current.stop());
        own.current = '';
        setPhase('idle');
    }
    return {
        phase,
        error,
        level: () => recorder.current?.level ?? 0,
        elapsed: () => (recorder.current ? Date.now() - recorder.current.recording.started : 0),
        waiting: waiting.map((recording) => ({ ...recording, busy: working.has(recording.id) })),
        toggle,
    };
}
