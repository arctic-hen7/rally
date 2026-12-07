import { Fragment, useEffect, useLayoutEffect, useState, useRef, type ReactNode } from 'react';
import { Activity, ArrowUp, AtSign, ChevronDown, ChevronRight, Hash, MessageSquare } from 'lucide-react';
import { Button, IconButton, RowButton } from './components/controls';
import { Avatar } from './components/identity';
import { EmptyState, FieldError } from './components/layout';
import { api } from './api';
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
}: {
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
                className="mt-2 inline-flex min-h-7 items-center gap-1.5 rounded-full border border-accent/20 bg-accent/8 px-2.5 text-xs text-accent hover:bg-accent/15 pointer-coarse:min-h-11 [&>svg]:size-3"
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
                        <p>
                            {inline
                                ? 'Send a message to start this chat.'
                                : 'Send a message or mention an agent in this mission.'}
                        </p>
                    </EmptyState>
                </div>
            ) : (
                <div className="mx-auto max-w-thread space-y-5 py-5">
                    {more && !end && (
                        <Button disabled={loading} onClick={previous}>
                            Earlier messages
                        </Button>
                    )}
                    {error && <FieldError>{error}</FieldError>}
                    {messages.map((message, index) => {
                        const date = new Date(message.created);
                        const newDay =
                            index === 0 ||
                            date.toDateString() !== new Date(messages[index - 1].created).toDateString();
                        const own = message.actor === user && message.source === 'rally';
                        if (message.source === 'error' || message.source === 'event')
                            return (
                                <div id={'msg-' + message.id} key={message.id} className="text-sm text-muted">
                                    {message.source === 'error' ? (
                                        <FieldError>{message.body}</FieldError>
                                    ) : (
                                        message.body
                                    )}
                                    {runs.filter((run) => run.trigger === message.id).map(work)}
                                </div>
                            );
                        return (
                            <Fragment key={message.id}>
                                {newDay && (
                                    <div className="flex items-center gap-3 text-[11px] text-muted before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">
                                        {date.toLocaleDateString(undefined, {
                                            month: 'short',
                                            day: 'numeric',
                                            year: 'numeric',
                                        })}
                                    </div>
                                )}
                                <article
                                    id={'msg-' + message.id}
                                    className={`flex scroll-mt-4 items-start gap-3 ${own ? 'flex-row-reverse' : ''}`}
                                >
                                    <Avatar name={message.author} agent={message.source === 'agent'} />
                                    <div className={`min-w-0 ${own ? 'max-w-[85%]' : 'flex-1'}`}>
                                        <header
                                            className={`mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] ${own ? 'justify-end' : ''}`}
                                        >
                                            <strong className="font-semibold">{message.author}</strong>
                                            {message.source !== 'rally' && (
                                                <span className="rounded border border-line px-1 text-[10px] text-muted">
                                                    {message.source}
                                                </span>
                                            )}
                                            <time
                                                className="text-[11px] text-muted"
                                                dateTime={message.created}
                                            >
                                                {date.toLocaleTimeString([], {
                                                    hour: 'numeric',
                                                    minute: '2-digit',
                                                })}
                                            </time>
                                        </header>
                                        <div
                                            className={
                                                own
                                                    ? 'rounded-2xl rounded-tr-md bg-elevated px-4 py-2.5'
                                                    : undefined
                                            }
                                        >
                                            <Body text={message.body} links={message.links} />
                                        </div>
                                        {runs.filter((run) => run.trigger === message.id).map(work)}
                                    </div>
                                </article>
                            </Fragment>
                        );
                    })}
                    {inline && forward === null && unplaced.map(work)}
                    {forward !== null && (
                        <Button disabled={loading} onClick={subsequent}>
                            Later messages
                        </Button>
                    )}
                </div>
            )}
        </div>
    );
}

type Suggestion = { id: string; name: string; display?: string };

export function ChatComposer({
    title,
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
}: {
    title: string;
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
    function insert(prefix: string) {
        insertPrefix?.(prefix);
        input.current?.focus();
    }
    return (
        <div data-composer="" className="safe-x safe-bottom pt-1 [--bottom-gap:clamp(.75rem,2vh,1.5rem)]">
            <div className="mx-auto max-w-thread">
                <div className="mb-2 max-h-[24dvh] space-y-1.5 overflow-auto overscroll-contain empty:hidden [@media(max-height:480px)]:max-h-[16dvh]">
                    {children}
                </div>
                <div className="composer-box relative rounded-3xl border border-control bg-elevated p-2 shadow-lg shadow-black/10 focus-within:border-muted/80">
                    {suggestions && suggestions.length > 0 && (
                        <div className="absolute bottom-full left-0 z-10 mb-2 max-h-[36dvh] w-72 max-w-full overflow-auto rounded-panel border border-control bg-elevated p-1.5 shadow-panel">
                            {suggestions.map((item) => (
                                <RowButton
                                    key={item.id}
                                    onClick={() => {
                                        pick?.(item);
                                        input.current?.focus();
                                    }}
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
                        placeholder={`Message ${title}…`}
                        className="block max-h-[20dvh] min-h-12 w-full resize-none bg-transparent px-3 py-2 text-[15px] leading-relaxed outline-none placeholder:text-muted [field-sizing:content] pointer-coarse:text-base [@media(max-height:480px)]:min-h-10"
                        onChange={(e) => change(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                if (!disabled) send();
                            }
                        }}
                    />
                    <div className="flex items-center gap-1 px-1">
                        <div className="composer-options flex min-w-0 flex-wrap items-center">
                            {insertPrefix && (
                                <>
                                    <IconButton
                                        title="Mention a teammate or agent"
                                        onClick={() => insert('@')}
                                    >
                                        <AtSign />
                                    </IconButton>
                                    <IconButton title="Link a mission" onClick={() => insert('#')}>
                                        <Hash />
                                    </IconButton>
                                </>
                            )}
                            {options}
                        </div>
                        <IconButton
                            title="Send message"
                            tone="primary"
                            className="ms-auto rounded-full"
                            disabled={disabled}
                            onClick={() => {
                                setMenu(false);
                                send();
                            }}
                        >
                            <ArrowUp />
                        </IconButton>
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
            </div>
        </div>
    );
}
