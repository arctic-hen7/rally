import { RowButton } from './components/controls';
import { useEffect, useState, type ReactNode } from 'react';
import { ChevronRight, MessageSquare, Terminal } from 'lucide-react';
import { api } from './api';
import { kindOf } from './place';

export type ThreadSummary = { id: string; kind: string; title: string };

// A mission or workspace in the sidebar, with its conversations on demand
export function MissionNav({
    mission,
    icon,
    active,
    thread,
    revision,
    focusedThreads,
    openMission,
    openThread,
}: {
    mission: { id: string; title: string; kind?: string };
    icon: ReactNode;
    active: boolean;
    thread?: string;
    revision: number;
    focusedThreads?: ThreadSummary[];
    openMission: (id: string) => void;
    openThread: (id: string) => void;
}) {
    const workspace = kindOf(mission) === 'workspace';
    const [expanded, setExpanded] = useState(false);
    const [loadedThreads, setThreads] = useState<ThreadSummary[]>([]);
    const [error, setError] = useState('');
    // A workspace is navigated through its chats, so show them while it is open
    useEffect(() => {
        if (active && workspace) setExpanded(true);
    }, [active, workspace]);
    useEffect(() => {
        if (!expanded || focusedThreads) return;
        let current = true;
        api('thread.list', { mission: mission.id })
            .then((rows) => {
                if (current) {
                    setThreads(rows);
                    setError('');
                }
            })
            .catch((e) => {
                if (current) setError(e.message);
            });
        return () => {
            current = false;
        };
    }, [expanded, mission.id, revision, focusedThreads]);
    const threads = (focusedThreads ?? loadedThreads).filter((t) => t.kind !== 'working');
    const hosted = threads.filter((t) => t.kind !== 'external');
    const external = threads.filter((t) => t.kind === 'external');
    const row = (t: ThreadSummary) => (
        <RowButton
            key={t.id}
            compact
            aria-current={active && thread === t.id ? 'page' : undefined}
            onClick={() => openThread(t.id)}
            title={t.title}
        >
            {t.kind === 'external' ? <Terminal /> : <MessageSquare />}
            <span className="truncate">{t.title}</span>
        </RowButton>
    );
    return (
        <div className="mission-tree">
            <div
                data-active={active && !(expanded && threads.some((t) => t.id === thread))}
                className="group flex min-w-0 items-center rounded-control text-secondary hover:bg-hover/70 hover:text-ink data-[active=true]:bg-selection data-[active=true]:text-ink"
            >
                <button
                    className="flex min-h-8 min-w-0 flex-1 items-center gap-2.5 rounded-control ps-2.5 text-start text-[13px] pointer-coarse:min-h-11"
                    title={mission.title}
                    aria-current={active ? 'page' : undefined}
                    aria-label={mission.title}
                    onClick={() => openMission(mission.id)}
                >
                    <span className="grid size-4 shrink-0 place-items-center text-muted [&>svg]:size-4">
                        {icon}
                    </span>
                    <span className="truncate">{mission.title}</span>
                </button>
                <button
                    className="me-0.5 grid size-7 shrink-0 place-items-center rounded-md text-muted opacity-0 group-hover:opacity-100 hover:bg-hover hover:text-ink focus-visible:opacity-100 aria-expanded:opacity-100 pointer-coarse:size-11 pointer-coarse:opacity-100 [&>svg]:size-3.5 [&>svg]:transition-transform aria-expanded:[&>svg]:rotate-90 motion-reduce:[&>svg]:transition-none"
                    aria-expanded={expanded}
                    aria-label={'Show conversations in ' + mission.title}
                    onClick={() => setExpanded(!expanded)}
                >
                    <ChevronRight />
                </button>
            </div>
            {expanded && (
                <div className="my-0.5 ms-[1.0625rem] space-y-px border-l border-line ps-1.5">
                    {error && !focusedThreads && (
                        <small className="block px-2 py-1 text-danger" role="alert">
                            {error}
                        </small>
                    )}
                    {hosted.map(row)}
                    {!hosted.length && !error && (
                        <small className="block px-2 py-1">
                            {workspace ? 'No chats yet' : 'No threads yet'}
                        </small>
                    )}
                    {external.length > 0 && (
                        <details className="group/external">
                            <summary className="flex min-h-7 cursor-pointer list-none items-center gap-2 rounded-control px-2 text-xs text-muted hover:text-ink pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
                                <ChevronRight className="size-3 transition-transform group-open/external:rotate-90 motion-reduce:transition-none" />
                                External sessions
                                <span className="ms-auto tabular-nums">{external.length}</span>
                            </summary>
                            {external.map(row)}
                        </details>
                    )}
                </div>
            )}
        </div>
    );
}
