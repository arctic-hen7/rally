import { RowButton } from './components/controls';
import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, LockKeyhole, MessageSquare, Star, Terminal } from 'lucide-react';
import { api } from './api';

export type ThreadSummary = { id: string; kind: string; title: string };
export function MissionNav({
    mission,
    active,
    thread,
    revision,
    focusedThreads,
    openMission,
    openThread,
}: {
    mission: { id: string; title: string; kind?: string; private?: boolean };
    active: boolean;
    thread?: string;
    revision: number;
    focusedThreads?: ThreadSummary[];
    openMission: (id: string) => void;
    openThread: (id: string) => void;
}) {
    const [expanded, setExpanded] = useState(false);
    const [loadedThreads, setThreads] = useState<ThreadSummary[]>([]);
    const [error, setError] = useState('');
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
    const threads = focusedThreads ?? loadedThreads;
    const groups =
        mission.kind === 'workspace' || mission.kind === 'bot'
            ? [{ label: 'Chats', rows: threads.filter((t) => t.kind !== 'working') }]
            : [
                  { label: 'Threads', rows: threads.filter((t) => t.kind === 'main' || t.kind === 'hosted') },
                  { label: 'External sessions', rows: threads.filter((t) => t.kind === 'external') },
              ];
    return (
        <div className="mission-tree">
            <div
                data-active={active}
                className="ms-2 flex min-w-0 items-center rounded-control text-secondary hover:bg-elevated data-[active=true]:bg-selection data-[active=true]:text-ink"
            >
                <button
                    className="grid size-6 shrink-0 place-items-center rounded-control text-muted hover:text-ink pointer-coarse:size-11 [&>svg]:size-3.5"
                    aria-expanded={expanded}
                    aria-label={'Show conversations in ' + mission.title}
                    onClick={() => setExpanded(!expanded)}
                >
                    {expanded ? <ChevronDown /> : <ChevronRight />}
                </button>
                <button
                    className="flex min-w-0 flex-1 items-center justify-between gap-1.5 rounded-control py-1.5 pe-2 text-start text-[13px] pointer-coarse:min-h-11 [&>span]:truncate [&>code]:text-[10px] [&>code]:text-muted"
                    title={mission.title}
                    aria-current={active ? 'page' : undefined}
                    aria-label={mission.title}
                    onClick={() => openMission(mission.id)}
                >
                    <span>{mission.title}</span>
                    {mission.private && <LockKeyhole aria-label="Private" size={12} />}
                    <code>#{mission.id.split('-').at(-1)?.replace(/^m_/, '')}</code>
                </button>
            </div>
            {expanded && (
                <div className="my-1 ms-6 space-y-1 border-l border-line ps-2 [&_summary]:cursor-pointer [&_summary]:py-1 [&_summary]:text-xs [&_summary]:text-muted [&_summary_small]:ms-2 [&_button_span]:truncate [&_details>small]:px-2">
                    {error && !focusedThreads && (
                        <small className="text-danger" role="alert">
                            {error}
                        </small>
                    )}
                    {groups.map(({ label, rows }) => (
                        <details key={label} open={label !== 'External sessions' || undefined}>
                            <summary>
                                {label}
                                <small>{rows.length}</small>
                            </summary>
                            {rows.map((t) => (
                                <RowButton
                                    key={t.id}
                                    compact
                                    aria-current={active && thread === t.id ? 'page' : undefined}
                                    onClick={() => openThread(t.id)}
                                    title={t.title}
                                >
                                    {t.kind === 'main' ? (
                                        <Star aria-label="Default thread" />
                                    ) : t.kind === 'external' ? (
                                        <Terminal />
                                    ) : (
                                        <MessageSquare />
                                    )}
                                    <span>{t.title}</span>
                                </RowButton>
                            ))}
                            {!rows.length && <small>No sessions yet</small>}
                        </details>
                    ))}
                </div>
            )}
        </div>
    );
}
