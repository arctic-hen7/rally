import { ChevronRight, Flag, LockKeyhole, Plus } from 'lucide-react';
import { Button, IconButton } from './components/controls';
import { StatusDot } from './components/identity';
import { EmptyState, Page, TopBar } from './components/layout';
import { kindOf, placeKey } from './place';

type Mission = { id: string; title: string; topic: string | null; status: string; private?: boolean };

export function MissionsPage({
    all,
    open,
    newMission,
    newTopic,
}: {
    all: any;
    open: (id: string) => void;
    newMission: (topic?: string) => void;
    newTopic: () => void;
}) {
    const missions: Mission[] = all.missions.filter((row: any) => kindOf(row) === 'mission');
    const groups = [
        ...all.topics.map((topic: any) => ({
            topic,
            rows: missions.filter((row) => row.topic === topic.slug),
        })),
        { topic: null, rows: missions.filter((row) => !row.topic) },
    ].filter((group) => group.topic || group.rows.length);
    const row = (m: Mission) => {
        const status = all.statuses.find((s: any) => s.id === m.status);
        return (
            <button
                className="grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1 border-t border-line px-4 py-3 text-left outline-offset-[-3px] first:border-t-0 hover:bg-hover/40 [&>svg]:size-4 [&>svg]:text-muted"
                key={m.id}
                onClick={() => open(m.id)}
            >
                <span className="grid min-w-0 gap-0.5">
                    <strong className="truncate text-sm font-medium">
                        {m.private && (
                            <LockKeyhole className="me-1.5 inline size-3.5 text-muted" aria-label="Private" />
                        )}
                        {m.title}
                    </strong>
                    <code className="text-[11px] text-muted">{placeKey(m.id)}</code>
                </span>
                {status ? (
                    <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-line bg-surface px-2 py-0.5 text-xs text-secondary">
                        <StatusDot color={status.color} />
                        {status.name}
                    </span>
                ) : (
                    <span />
                )}
                <ChevronRight />
            </button>
        );
    };
    return (
        <>
            <TopBar
                actions={
                    <>
                        <Button tone="quiet" onClick={newTopic}>
                            New topic
                        </Button>
                        <Button tone="primary" onClick={() => newMission()}>
                            <Plus />
                            New mission
                        </Button>
                    </>
                }
            >
                <h1>Missions</h1>
            </TopBar>
            <Page>
                <div className="mx-auto grid max-w-5xl gap-5">
                    {groups.map(({ topic, rows }) => (
                        <section
                            className="overflow-clip rounded-panel border border-line"
                            key={topic?.slug ?? ''}
                            aria-label={topic?.name ?? 'Missions without a topic'}
                        >
                            {topic && (
                                <header className="flex min-h-11 items-center gap-2 border-b border-line bg-surface ps-4 pe-2 text-[13px]">
                                    <b className="truncate">{topic.name}</b>
                                    <code className="text-[11px] text-muted">{placeKey(topic.slug)}</code>
                                    <span className="inline-flex min-w-5 justify-center rounded-md bg-elevated px-1.5 text-[11px] font-medium text-muted tabular-nums">
                                        {rows.length}
                                    </span>
                                    <IconButton
                                        className="ms-auto"
                                        title={'Add mission to ' + topic.name}
                                        onClick={() => newMission(topic.slug)}
                                    >
                                        <Plus />
                                    </IconButton>
                                </header>
                            )}
                            {rows.map(row)}
                            {!rows.length && (
                                <p className="px-4 py-3 text-[13px] text-muted">
                                    No missions in this topic yet.
                                </p>
                            )}
                        </section>
                    ))}
                    {!missions.length && (
                        <EmptyState icon={<Flag />} title="No missions yet">
                            <p>A mission holds the threads, repositories and agents for one piece of work.</p>
                            <Button onClick={() => newMission()}>Create your first mission</Button>
                        </EmptyState>
                    )}
                </div>
            </Page>
        </>
    );
}
