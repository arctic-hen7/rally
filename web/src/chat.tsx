import {
    Fragment,
    useEffect,
    useLayoutEffect,
    useState,
    useRef,
    type KeyboardEvent,
    type ReactNode,
} from 'react';
import {
    Activity,
    ArrowUp,
    AtSign,
    ChevronDown,
    ChevronRight,
    Download,
    Hash,
    LoaderCircle,
    MessageSquare,
    Mic,
    RotateCw,
    Square,
    Trash2,
} from 'lucide-react';
import { Button, IconButton, RowButton } from './components/controls';
import { Avatar } from './components/identity';
import { EmptyState, FieldError, Notice } from './components/layout';
import { api } from './api';
import { download, drop, transcribe, useDictation } from './dictation';
import { InlineWork } from './work';
import { Body } from './components/markdown';

type Message = {
    id: number;
    author: string;
    actor: string;
    source: string;
    created: string;
    body: string;
    links?: { label: string; target: string }[];
};

type Run = { id: string; name: string; trigger: number; status: string };

export function Timeline({
    thread,
    messages: latest,
    focusMessage,
    runs: recentRuns,
    more,
    inline,
    writable,
    active,
    user,
    openRun,
    empty,
}: {
    empty: string;
    thread: string;
    focusMessage?: number;
    messages: Message[];
    runs: Run[];
    more: boolean;
    inline: boolean;
    writable: boolean;
    active: Run[];
    user: string;
    openRun: (id: string) => void;
}) {
    const scroll = useRef<HTMLDivElement>(null);
    const [older, setOlder] = useState<Message[]>([]),
        [pastRuns, setPastRuns] = useState<Run[]>([]);
    const [end, setEnd] = useState(false),
        [loading, setLoading] = useState(false),
        [error, setError] = useState('');
    const anchor = useRef<{ id: number; y: number } | null>(null),
        follow = useRef(true);
    const seen = useRef<Message[]>([]);
    const [forward, setForward] = useState<number | null>(null);
    // Keep rows displaced by live updates while the reader is on this thread
    const messages = Array.from(
        new Map(
            (forward === null ? [...older, ...seen.current, ...latest] : older).map((m) => [m.id, m]),
        ).values(),
    ).sort((a, b) => a.id - b.id);
    const runs = Array.from(new Map([...pastRuns, ...recentRuns].map((r) => [r.id, r])).values());
    useLayoutEffect(() => {
        seen.current = messages;
        if (!scroll.current) return;
        if (anchor.current) {
            const row = document.getElementById('msg-' + anchor.current.id);
            if (row) scroll.current.scrollTop += row.getBoundingClientRect().top - anchor.current.y;
            anchor.current = null;
        } else if (follow.current) scroll.current.scrollTop = scroll.current.scrollHeight;
    }, [messages[0]?.id, messages.at(-1)?.id]);
    // Stay at the end as the timeline or its rows resize, such as when a live call replaces the
    // composer or late fonts reflow the text
    useEffect(() => {
        const el = scroll.current;
        if (!el) return;
        const resized = new ResizeObserver(() => {
            if (follow.current) el.scrollTop = el.scrollHeight;
        });
        resized.observe(el);
        if (el.firstElementChild) resized.observe(el.firstElementChild);
        return () => resized.disconnect();
    }, [messages.length === 0]);
    const [located, setLocated] = useState(0);
    useEffect(() => {
        if (!focusMessage) return;
        let live = true;
        if (document.getElementById('msg-' + focusMessage)) setLocated(focusMessage);
        else
            api('thread.show', { thread, before: focusMessage + 1 })
                .then((page) => {
                    if (live) {
                        setOlder(page.messages);
                        setPastRuns(page.runs);
                        setForward(page.messages.at(-1)?.id ?? null);
                        setEnd(!page.more);
                        setLocated(focusMessage);
                    }
                })
                .catch((e) => {
                    if (live) setError(e.message);
                });
        return () => {
            live = false;
        };
    }, [thread, focusMessage]);
    useLayoutEffect(() => {
        if (located) document.getElementById('msg-' + located)?.scrollIntoView({ block: 'center' });
    }, [located]);
    async function subsequent() {
        setLoading(true);
        try {
            const page = await api('thread.show', { thread, after: forward });
            setOlder((rows) => [...rows, ...page.messages]);
            setPastRuns((rows) => [...rows, ...page.runs]);
            const through = page.messages.at(-1)?.id;
            setForward(page.more && through < latest[0]?.id ? through : null);
        } catch (e: any) {
            setError(e.message);
        } finally {
            setLoading(false);
        }
    }
    async function previous() {
        setLoading(true);
        try {
            const first = messages[0].id;
            const page = await api('thread.show', { thread, before: first });
            const row = document.getElementById('msg-' + first);
            if (row && page.messages.length)
                anchor.current = { id: first, y: row.getBoundingClientRect().top };
            setOlder((rows) => [...page.messages, ...rows]);
            setPastRuns((rows) => [...page.runs, ...rows]);
            setEnd(!page.more);
        } catch (e: any) {
            setError(e.message);
        } finally {
            setLoading(false);
        }
    }
    function work(run: Run) {
        if (run.status === 'held') return null;
        if (inline) return <InlineWork key={run.id} run={run} writable={writable} />;
        return (
            <button
                key={run.id}
                onClick={() => openRun(run.id)}
                className="inline-flex min-h-7 items-center gap-1.5 self-start rounded-full border border-accent/20 bg-accent/8 px-2.5 text-xs text-accent hover:bg-accent/15 pointer-coarse:min-h-11 [&>svg]:size-3"
            >
                <Activity />
                {run.name}{' '}
                {active.some((r) => r.id === run.id)
                    ? 'is working'
                    : run.status === 'done'
                      ? 'finished'
                      : run.status}
                <ChevronRight />
            </button>
        );
    }
    // Agent work sits in the replying agent's column, between the request and its answer
    const activity = (items: Run[]) =>
        items.length > 0 && <div className="mt-4 flex flex-col gap-2 ps-11">{items.map(work)}</div>;
    const unplaced = active.filter((run) => !messages.some((m) => m.id === run.trigger));
    return (
        <div
            ref={scroll}
            onScroll={(e) => {
                const el = e.currentTarget;
                follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
            }}
            className="timeline safe-x min-h-[min(4rem,12dvh)] flex-1 overflow-y-auto overscroll-contain"
        >
            {messages.length === 0 && !(inline && unplaced.length) ? (
                <div className="grid min-h-full place-items-center">
                    <EmptyState icon={<MessageSquare />} title="Start the conversation">
                        <p>{empty}</p>
                    </EmptyState>
                </div>
            ) : (
                <div className="mx-auto flex max-w-thread flex-col py-5">
                    {more && !end && (
                        <Button
                            className="mb-4 self-center"
                            tone="quiet"
                            disabled={loading}
                            onClick={previous}
                        >
                            Earlier messages
                        </Button>
                    )}
                    {error && <FieldError>{error}</FieldError>}
                    {messages.map((message, index) => {
                        const date = new Date(message.created);
                        const prior = messages[index - 1];
                        const newDay =
                            !prior || date.toDateString() !== new Date(prior.created).toDateString();
                        const own = message.actor === user && message.source === 'rally';
                        const triggered = runs.filter((run) => run.trigger === message.id);
                        if (message.source === 'error' || message.source === 'event')
                            return (
                                <div
                                    id={'msg-' + message.id}
                                    key={message.id}
                                    className="mt-4 text-[13px] text-muted"
                                >
                                    {message.source === 'error' ? (
                                        <FieldError>{message.body}</FieldError>
                                    ) : (
                                        <p className="text-center">{message.body}</p>
                                    )}
                                    {activity(triggered)}
                                </div>
                            );
                        // Consecutive messages from one author read as a single turn
                        const answering = !newDay && runs.some((run) => run.trigger === prior.id);
                        const continued =
                            !newDay &&
                            !answering &&
                            prior.actor === message.actor &&
                            prior.source === message.source &&
                            date.getTime() - new Date(prior.created).getTime() < 5 * 60_000;
                        const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
                        return (
                            <Fragment key={message.id}>
                                {newDay && (
                                    <div className="my-3 flex items-center gap-3 text-[11px] text-muted first:mt-0 before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">
                                        {date.toLocaleDateString(undefined, {
                                            weekday: 'short',
                                            month: 'short',
                                            day: 'numeric',
                                            year:
                                                date.getFullYear() === new Date().getFullYear()
                                                    ? undefined
                                                    : 'numeric',
                                        })}
                                    </div>
                                )}
                                <article
                                    id={'msg-' + message.id}
                                    title={own || continued ? time : undefined}
                                    className={`flex scroll-mt-4 items-start gap-3 ${continued ? 'mt-1.5' : answering ? 'mt-2' : 'mt-5'} ${own ? 'justify-end' : ''}`}
                                >
                                    {own ? (
                                        <div className="max-w-[min(85%,36rem)] rounded-2xl rounded-br-md bg-elevated px-4 py-2.5 [&_p]:text-ink">
                                            <Body text={message.body} links={message.links} />
                                        </div>
                                    ) : (
                                        <>
                                            {continued ? (
                                                <span className="w-8 shrink-0" />
                                            ) : (
                                                <Avatar
                                                    name={message.author}
                                                    agent={message.source === 'agent'}
                                                />
                                            )}
                                            <div className="min-w-0 flex-1">
                                                {!continued && (
                                                    <header className="mb-1 flex flex-wrap items-baseline gap-x-2 text-[13px]">
                                                        <strong className="font-semibold text-ink">
                                                            {message.author}
                                                        </strong>
                                                        {!['rally', 'agent'].includes(message.source) && (
                                                            <span className="rounded border border-line px-1 text-[10px] text-muted">
                                                                {message.source}
                                                            </span>
                                                        )}
                                                        <time
                                                            className="text-[11px] text-muted"
                                                            dateTime={message.created}
                                                        >
                                                            {time}
                                                        </time>
                                                    </header>
                                                )}
                                                <Body text={message.body} links={message.links} />
                                            </div>
                                        </>
                                    )}
                                </article>
                                {activity(triggered)}
                            </Fragment>
                        );
                    })}
                    {inline && forward === null && activity(unplaced)}
                    {forward !== null && (
                        <Button
                            className="mt-4 self-center"
                            tone="quiet"
                            disabled={loading}
                            onClick={subsequent}
                        >
                            Later messages
                        </Button>
                    )}
                </div>
            )}
        </div>
    );
}

type Suggestion = { id: string; name: string; display?: string };

function clock(ms: number) {
    const seconds = Math.floor(ms / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function ChatComposer({
    placeholder,
    value,
    disabled,
    suggestions,
    change,
    insertPrefix,
    pick,
    send,
    children,
    options,
    queue,
    mentions = true,
    footer,
    dictation,
    live,
}: {
    // The draft that dictation fills, if the composer offers it
    dictation?: string;
    // Shown in place of Send while the composer is empty
    live?: ReactNode;
    placeholder: string;
    mentions?: boolean;
    footer?: ReactNode;
    value: string;
    disabled: boolean;
    suggestions?: Suggestion[];
    change: (text: string) => void;
    insertPrefix?: (prefix: string) => void;
    pick?: (item: Suggestion) => void;
    send: () => void;
    options?: ReactNode;
    queue?: () => void;
    children?: ReactNode;
}) {
    const input = useRef<HTMLTextAreaElement>(null);
    const [menu, setMenu] = useState(false),
        [above, setAbove] = useState(false);
    // Completions follow the keyboard as in any editor: arrows move, Tab or Enter takes, Escape hides
    const [active, setActive] = useState(0),
        [dismissed, setDismissed] = useState('');
    const listed = suggestions?.length && dismissed !== value ? suggestions : [];
    const current = listed[Math.min(active, listed.length - 1)];
    const listedIds = listed.map((item) => item.id).join();
    useEffect(() => setActive(0), [listedIds]);
    const dictate = useDictation(dictation ?? '', () => input.current?.selectionStart ?? value.length);
    // Redraw the recording indicator as the level and clock move
    const [, redraw] = useState(0);
    useEffect(() => {
        if (dictate.phase !== 'recording') return;
        const timer = setInterval(() => redraw((n) => n + 1), 120);
        return () => clearInterval(timer);
    }, [dictate.phase]);
    function insert(prefix: string) {
        insertPrefix?.(prefix);
        input.current?.focus();
    }
    function complete(item: Suggestion) {
        pick?.(item);
        input.current?.focus();
    }
    function key(e: KeyboardEvent<HTMLTextAreaElement>) {
        if (e.nativeEvent.isComposing) return;
        if (current) {
            const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
            if (step) setActive((listed.length + listed.indexOf(current) + step) % listed.length);
            else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) complete(current);
            else if (e.key === 'Escape') setDismissed(value);
            else return;
            e.preventDefault();
        } else if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            if (!disabled) send();
        }
    }
    return (
        <div data-composer="" className="safe-x safe-bottom pt-1 [--bottom-gap:clamp(.75rem,2vh,1.5rem)]">
            <div className="mx-auto max-w-thread">
                {/* Notices rise out from behind the composer, as a shelf on its top edge */}
                <div className="composer-tray mx-6 max-h-[24dvh] divide-y divide-line overflow-auto overscroll-contain rounded-t-2xl border border-b-0 border-control bg-surface empty:hidden [@media(max-height:480px)]:max-h-[16dvh] [&>*]:rounded-none [&>*]:border-0 [&>*]:bg-transparent [&>*]:px-4 [&>*]:py-2">
                    {dictate.phase === 'recording' && (
                        <Notice>
                            <span
                                aria-hidden
                                className="size-2 rounded-full bg-danger transition-transform"
                                style={{ transform: `scale(${1 + dictate.level() * 1.4})` }}
                            />
                            <span role="status">Recording {clock(dictate.elapsed())}</span>
                        </Notice>
                    )}
                    {dictate.waiting.map((recording) => (
                        <Notice tone="warning" key={recording.id}>
                            <Mic />
                            <span className="min-w-0 flex-1">
                                {recording.busy
                                    ? 'Transcribing'
                                    : recording.error
                                      ? "Couldn't transcribe"
                                      : 'Unfinished'}{' '}
                                dictation from{' '}
                                {new Date(recording.started).toLocaleTimeString([], { timeStyle: 'short' })} ·{' '}
                                {clock((recording.samples / 16000) * 1000)}
                                {recording.error && !recording.busy && (
                                    <small className="block text-secondary">{recording.error}</small>
                                )}
                            </span>
                            <Button disabled={recording.busy} onClick={() => transcribe(recording)}>
                                <RotateCw />
                                Retry
                            </Button>
                            <Button onClick={() => download(recording)}>
                                <Download />
                                Download
                            </Button>
                            <Button tone="quiet" disabled={recording.busy} onClick={() => drop(recording)}>
                                <Trash2 />
                                Drop it
                            </Button>
                        </Notice>
                    ))}
                    {dictate.error && <FieldError>{dictate.error}</FieldError>}
                    {children}
                </div>
                <div className="composer-box relative z-1 rounded-3xl border border-control bg-elevated p-2 shadow-lg shadow-black/10 focus-within:border-muted/80">
                    {current && (
                        <div
                            id="composer-completions"
                            role="listbox"
                            aria-label="Suggestions"
                            className="absolute bottom-full left-0 z-10 mb-2 max-h-[36dvh] w-72 max-w-full overflow-auto rounded-panel border border-control bg-elevated p-1.5 shadow-panel"
                        >
                            {listed.map((item) => (
                                <RowButton
                                    key={item.id}
                                    id={'completion-' + item.id}
                                    role="option"
                                    tabIndex={-1}
                                    aria-selected={item === current}
                                    className="aria-selected:bg-hover aria-selected:text-ink"
                                    ref={(row) => {
                                        if (item === current) row?.scrollIntoView({ block: 'nearest' });
                                    }}
                                    onMouseMove={() => setActive(listed.indexOf(item))}
                                    onClick={() => complete(item)}
                                >
                                    {item.display ? <Hash /> : <Avatar small name={item.name} />}
                                    <strong className="truncate">{item.display || item.name}</strong>
                                    {item.display && (
                                        <span className="min-w-0 truncate text-xs text-muted">
                                            {item.name}
                                        </span>
                                    )}
                                </RowButton>
                            ))}
                        </div>
                    )}
                    <textarea
                        ref={input}
                        aria-label="Message"
                        rows={1}
                        value={value}
                        placeholder={placeholder}
                        className="block max-h-[20dvh] min-h-12 w-full resize-none bg-transparent px-3 py-2 text-[15px] leading-relaxed outline-none placeholder:text-muted [field-sizing:content] pointer-coarse:text-base [@media(max-height:480px)]:min-h-10"
                        aria-autocomplete="list"
                        aria-controls={current ? 'composer-completions' : undefined}
                        aria-activedescendant={current ? 'completion-' + current.id : undefined}
                        onChange={(e) => change(e.target.value)}
                        onKeyDown={key}
                    />
                    <div className="flex items-center gap-1 px-1">
                        <div className="composer-options flex min-w-0 flex-wrap items-center">
                            {insertPrefix && mentions && (
                                <IconButton title="Mention a teammate or agent" onClick={() => insert('@')}>
                                    <AtSign />
                                </IconButton>
                            )}
                            {insertPrefix && (
                                <IconButton title="Link a mission" onClick={() => insert('#')}>
                                    <Hash />
                                </IconButton>
                            )}
                            {options}
                        </div>
                        <div className="ms-auto flex items-center gap-1">
                            {dictation && (
                                <IconButton
                                    title={
                                        dictate.phase === 'recording'
                                            ? 'Stop and transcribe'
                                            : dictate.phase === 'transcribing'
                                              ? 'Transcribing'
                                              : 'Dictate'
                                    }
                                    aria-pressed={dictate.phase === 'recording'}
                                    className="rounded-full aria-pressed:bg-danger/15! aria-pressed:text-danger!"
                                    disabled={dictate.phase === 'transcribing'}
                                    onClick={dictate.toggle}
                                >
                                    {dictate.phase === 'recording' ? (
                                        <Square className="fill-current" />
                                    ) : dictate.phase === 'transcribing' ? (
                                        <LoaderCircle className="animate-spin motion-reduce:animate-none" />
                                    ) : (
                                        <Mic />
                                    )}
                                </IconButton>
                            )}
                            {live && !value && dictate.phase === 'idle' ? (
                                live
                            ) : (
                                <IconButton
                                    title="Send message"
                                    tone="primary"
                                    className="rounded-full"
                                    disabled={disabled}
                                    onClick={() => {
                                        setMenu(false);
                                        send();
                                    }}
                                >
                                    <ArrowUp />
                                </IconButton>
                            )}
                        </div>
                        {queue && !disabled && (
                            <div
                                className="relative"
                                onBlur={(e) => {
                                    if (!e.currentTarget.contains(e.relatedTarget)) setMenu(false);
                                }}
                            >
                                <IconButton
                                    className="send-options"
                                    title="Send options"
                                    aria-expanded={menu}
                                    onClick={(e) => {
                                        setAbove(
                                            e.currentTarget.getBoundingClientRect().bottom + 108 >
                                                window.innerHeight,
                                        );
                                        setMenu(!menu);
                                    }}
                                >
                                    <ChevronDown />
                                </IconButton>
                                {menu && (
                                    <div
                                        className={`absolute end-0 z-20 w-max rounded-control border border-control bg-elevated p-1 shadow-panel ${above ? 'bottom-full mb-1' : 'top-full mt-1'}`}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Escape') setMenu(false);
                                        }}
                                    >
                                        <RowButton
                                            onClick={() => {
                                                setMenu(false);
                                                send();
                                            }}
                                        >
                                            Steer now
                                        </RowButton>
                                        <RowButton
                                            onClick={() => {
                                                setMenu(false);
                                                queue();
                                            }}
                                        >
                                            Queue for next turn
                                        </RowButton>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                </div>
                {footer && <p className="mt-1.5 text-center text-[11px] text-muted">{footer}</p>}
            </div>
        </div>
    );
}
