import { Fragment, useEffect, useRef, type ReactNode } from 'react';
import { Activity, ArrowUp, AtSign, ChevronRight, Hash, MessageSquare } from 'lucide-react';
import { IconButton, RowButton } from './components/controls';
import { Avatar } from './components/identity';
import { EmptyState } from './components/layout';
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
    messages,
    runs,
    active,
    user,
    openRun,
}: {
    thread: string;
    messages: Message[];
    runs: Run[];
    active: Run[];
    user: string;
    openRun: (id: string) => void;
}) {
    const scroll = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
    }, [thread, messages.length]);

    return (
        <div
            ref={scroll}
            className="timeline safe-x min-h-[min(4rem,12dvh)] flex-1 overflow-y-auto overscroll-contain"
        >
            {messages.length === 0 ? (
                <div className="grid min-h-full place-items-center">
                    <EmptyState icon={<MessageSquare />} title="Start the conversation">
                        <p>Send a message or mention an agent in this mission.</p>
                    </EmptyState>
                </div>
            ) : (
                <div className="mx-auto max-w-thread space-y-5 py-5">
                    {messages.map((message, index) => {
                        const date = new Date(message.created);
                        const newDay =
                            index === 0 ||
                            date.toDateString() !== new Date(messages[index - 1].created).toDateString();
                        const own = message.actor === user && message.source === 'rally';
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
                                        {runs
                                            .filter((run) => run.trigger === message.id)
                                            .map((run) => (
                                                <button
                                                    key={run.id}
                                                    onClick={() => openRun(run.id)}
                                                    className="mt-2 inline-flex min-h-7 items-center gap-1.5 rounded-full border border-accent/20 bg-accent/8 px-2.5 text-xs text-accent hover:bg-accent/15 pointer-coarse:min-h-11 [&>svg]:size-3"
                                                >
                                                    <Activity />
                                                    {run.name}{' '}
                                                    {active.includes(run)
                                                        ? 'is working'
                                                        : run.status === 'done'
                                                          ? 'finished'
                                                          : run.status}
                                                    <ChevronRight />
                                                </button>
                                            ))}
                                    </div>
                                </article>
                            </Fragment>
                        );
                    })}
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
}: {
    title: string;
    value: string;
    disabled: boolean;
    suggestions: Suggestion[];
    change: (text: string) => void;
    insertPrefix: (prefix: string) => void;
    pick: (item: Suggestion) => void;
    send: () => void;
    children: ReactNode;
}) {
    const input = useRef<HTMLTextAreaElement>(null);
    function insert(prefix: string) {
        insertPrefix(prefix);
        input.current?.focus();
    }
    return (
        <div data-composer="" className="safe-x safe-bottom pt-1 [--bottom-gap:clamp(.75rem,2vh,1.5rem)]">
            <div className="mx-auto max-w-thread">
                <div className="mb-2 max-h-[24dvh] space-y-1.5 overflow-auto overscroll-contain empty:hidden [@media(max-height:480px)]:max-h-[16dvh]">
                    {children}
                </div>
                <div className="relative rounded-3xl border border-control bg-elevated p-2 shadow-lg shadow-black/10 focus-within:border-muted/80">
                    {suggestions.length > 0 && (
                        <div className="absolute bottom-full left-0 z-10 mb-2 max-h-[36dvh] w-72 max-w-full overflow-auto rounded-panel border border-control bg-elevated p-1.5 shadow-panel">
                            {suggestions.map((item) => (
                                <RowButton
                                    key={item.id}
                                    onClick={() => {
                                        pick(item);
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
                                send();
                            }
                        }}
                    />
                    <div className="flex items-center gap-1 px-1">
                        <IconButton title="Mention a teammate or agent" onClick={() => insert('@')}>
                            <AtSign />
                        </IconButton>
                        <IconButton title="Link a mission" onClick={() => insert('#')}>
                            <Hash />
                        </IconButton>
                        <IconButton
                            title="Send message"
                            tone="primary"
                            className="ms-auto rounded-full"
                            disabled={disabled}
                            onClick={send}
                        >
                            <ArrowUp />
                        </IconButton>
                    </div>
                </div>
            </div>
        </div>
    );
}
