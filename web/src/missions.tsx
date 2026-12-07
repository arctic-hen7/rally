import { useState } from 'react';
import { ChevronRight, Flag, LockKeyhole, Plus } from 'lucide-react';
import { api } from './api';
import { Modal } from './components/dialog';
import { Actions, Button, FieldLabel, IconButton, Input } from './components/controls';
import { StatusDot } from './components/identity';
import { Collection, EmptyState, FieldError, Page, TopBar } from './components/layout';
import { kindOf, placeKey } from './place';

type Mission = { id: string; title: string; topic: string | null; status: string; private?: boolean };

export function MissionsPage({
    all,
    open,
    newMission,
    refresh,
}: {
    all: any;
    open: (id: string) => void;
    newMission: (topic?: string) => void;
    refresh: () => void;
}) {
    const [creating, setCreating] = useState(false);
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
                className="grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1 px-4 py-3 text-left outline-offset-[-3px] hover:bg-hover/40 [&>svg]:size-4 [&>svg]:text-muted"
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
                        <Button tone="quiet" onClick={() => setCreating(true)}>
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
                {groups.map(({ topic, rows }) => (
                    <Collection
                        key={topic?.slug ?? ''}
                        title={
                            topic ? (
                                <>
                                    {topic.name}
                                    <code className="text-[11px] font-normal text-muted">
                                        {placeKey(topic.slug)}
                                    </code>
                                </>
                            ) : (
                                groups.length > 1 && 'Other missions'
                            )
                        }
                        action={
                            topic && (
                                <IconButton
                                    title={'Add mission to ' + topic.name}
                                    onClick={() => newMission(topic.slug)}
                                >
                                    <Plus />
                                </IconButton>
                            )
                        }
                        empty="No missions in this topic yet."
                    >
                        {rows.map(row)}
                    </Collection>
                ))}
                {!missions.length && (
                    <EmptyState icon={<Flag />} title="No missions yet">
                        <p>A mission holds the threads, repositories and agents for one piece of work.</p>
                        <Button onClick={() => newMission()}>Create your first mission</Button>
                    </EmptyState>
                )}
            </Page>
            {creating && (
                <NewTopic
                    taken={all.topics.map((t: any) => t.slug)}
                    close={() => setCreating(false)}
                    created={refresh}
                />
            )}
        </>
    );
}

// Development → dev, so its missions read as DEV-1, DEV-2…
const suggestKey = (name: string) => (name.toLowerCase().match(/[a-z0-9]+/)?.[0] ?? '').slice(0, 3);

function NewTopic({ taken, close, created }: { taken: string[]; close: () => void; created: () => void }) {
    const [name, setName] = useState(''),
        [key, setKey] = useState<string | null>(null),
        [error, setError] = useState(''),
        [busy, setBusy] = useState(false);
    const slug = key ?? suggestKey(name);
    const clash = taken.includes(slug);
    return (
        <Modal title="New topic" onClose={close}>
            <form
                className="grid gap-4 p-5"
                onSubmit={async (e) => {
                    e.preventDefault();
                    setBusy(true);
                    try {
                        await api('topic.create', { name: name.trim(), slug });
                        created();
                        close();
                    } catch (err: any) {
                        setError(err.message);
                    } finally {
                        setBusy(false);
                    }
                }}
            >
                <p className="text-[13px] text-secondary">
                    Topics group related missions and give them a shared key.
                </p>
                <FieldLabel>
                    Name
                    <Input
                        autoFocus
                        required
                        placeholder="Development"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                    />
                </FieldLabel>
                <FieldLabel>
                    Mission key
                    <Input
                        required
                        className="font-mono uppercase"
                        pattern="[A-Za-z0-9]+"
                        maxLength={12}
                        placeholder="DEV"
                        value={slug.toUpperCase()}
                        onChange={(e) => setKey(e.target.value.toLowerCase().replace(/[^a-z0-9]/g, ''))}
                    />
                    <small className={clash ? 'text-danger' : undefined}>
                        {clash
                            ? 'Another topic already uses this key.'
                            : slug
                              ? `Missions will be numbered ${slug.toUpperCase()}-1, ${slug.toUpperCase()}-2 and so on.`
                              : 'A short prefix for mission references.'}
                    </small>
                </FieldLabel>
                {error && <FieldError>{error}</FieldError>}
                <div className="flex justify-end">
                    <Actions>
                        <Button onClick={close}>Cancel</Button>
                        <Button
                            type="submit"
                            tone="primary"
                            disabled={busy || !name.trim() || !slug || clash}
                        >
                            Create topic
                        </Button>
                    </Actions>
                </div>
            </form>
        </Modal>
    );
}
