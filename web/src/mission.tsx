import { Timeline, ChatComposer } from './chat';
import { gitRequestHelp, TransportLabel } from './git-routing';
import { SecretsPanel } from './access';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
    Activity,
    Bell,
    Check,
    ChevronDown,
    PencilLine,
    Flag,
    GitBranch,
    Info,
    Layers,
    MessageSquare,
    PanelRight,
    PanelRightClose,
    Plus,
    SquarePen,
    Star,
    Terminal,
    Users,
} from 'lucide-react';
import { api } from './api';
import { choice, options, required } from './forms';
import { Avatar, StatusDot } from './components/identity';
import { IconButton, Actions, Button, RowButton } from './components/controls';
import { FieldError, Section, Panel, PanelBody, PanelHeader, Notice } from './components/layout';
import { Working } from './work';

function ThreadMenu({ children }: { children: ReactNode }) {
    return (
        <div className="popover absolute top-full left-3 z-10 mt-1 max-h-[38dvh] w-64 max-w-[calc(100%-1.5rem)] overflow-y-auto overscroll-contain rounded-panel border border-control bg-elevated p-1.5 shadow-panel @min-[720px]/chat:left-0 @min-[720px]/chat:max-w-none">
            {children}
        </div>
    );
}

export function Mission({
    m,
    t,
    all,
    me,
    edit,
    act,
    refresh,
    selectThread,
    run,
    setRun,
    details,
    setDetails,
}: any) {
    const [threads, setThreads] = useState(false),
        [external, setExternal] = useState(false),
        [allExternal, setAllExternal] = useState(false);
    const [body, setBody] = useState(''),
        [picked, setPicked] = useState<any[]>([]),
        [refs, setRefs] = useState<any[]>([]),
        [confirm, setConfirm] = useState(false),
        [error, setError] = useState(''),
        [busy, setBusy] = useState(false);
    const [members, setMembers] = useState<any[]>([]);
    const [membershipNotice, setMembershipNotice] = useState('');
    const tid = t.thread.id;
    useEffect(() => {
        setBody('');
        setPicked([]);
        setRefs([]);
        setConfirm(false);
        setError('');
        setThreads(false);
        setExternal(false);
    }, [tid]);
    useEffect(() => {
        let keep = true;
        api('member.list', { mission: m.id })
            .then((r) => {
                if (keep) setMembers(r);
            })
            .catch((e) => setError(e.message));
        return () => {
            keep = false;
        };
    }, [m.id, t.messages.length, all]);
    const agents = all.agents.filter((a: any) => a.introduce || members.some((m) => m.id === a.id));
    const mentionable = [...agents.map((x: any) => ({ ...x, kind: 'agent' })), ...all.people];
    const explicit = mentionable.filter((x) =>
        body.match(
            new RegExp(
                '(?:^|\\s)@' + x.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=$|[\\s,.!?;])',
                'i',
            ),
        ),
    );
    const addressed = Array.from(
        new Map(
            [...explicit, ...picked.filter((x) => body.includes('@' + x.name))].map((x) => [x.id, x]),
        ).values(),
    );
    const links = refs.filter((x) => body.includes(x.display));
    const active = t.runs.filter((r: any) =>
        ['working', 'queued', 'interrupted', 'stopping', 'continuing'].includes(r.status),
    );
    const observed = useRef('');
    useEffect(() => {
        const latest = active[0]?.id;
        if (latest && latest !== observed.current && window.matchMedia('(min-width:761px)').matches) {
            observed.current = latest;
            if (!run) {
                setRun(latest);
                setDetails(false);
            }
        }
    }, [active[0]?.id, tid]);
    const single =
        t.participants.length === 2 &&
        t.participants.some((p: any) => p.id === me.id) &&
        t.participants.some((p: any) => p.id.startsWith('a_'));
    const blocked = single && active.length > 0 && !addressed.length;
    const fresh = addressed.filter((p: any) => !members.some((x) => x.id === p.id));
    const needsConfirm = fresh.length > 0 && !confirm;
    const suggest = body.match(/(?:^|\s)([@#])([^\n@#]*)$/);
    const addedAgent =
        addressed.some((x: any) => x.kind === 'agent' && !t.participants.some((p: any) => p.id === x.id)) &&
        t.participants.some((p: any) => p.id.startsWith('a_'));
    const [linkedThreads, setLinkedThreads] = useState<any[]>([]);
    const linkedMission = suggest?.[1] === '#' && suggest[2].includes(':') ? suggest[2].split(':')[0] : '';
    useEffect(() => {
        let current = true;
        setLinkedThreads([]);
        if (
            linkedMission &&
            linkedMission !== m.id &&
            all.missions.some((x: any) => x.id === linkedMission)
        ) {
            api('thread.list', { mission: linkedMission })
                .then((result) => {
                    if (current) setLinkedThreads(result);
                })
                .catch(() => {});
        }
        return () => {
            current = false;
        };
    }, [linkedMission, m.id]);
    const candidates =
        suggest?.[1] === '@'
            ? mentionable.filter((x) => x.name.toLowerCase().includes(suggest[2].toLowerCase())).slice(0, 6)
            : suggest?.[1] === '#'
              ? [
                    ...all.missions.map((x: any) => ({ ...x, display: '#' + x.id, name: x.title })),
                    ...[...m.threads, ...linkedThreads]
                        .filter((x: any) => x.kind !== 'working')
                        .map((x: any) => ({
                            ...x,
                            display: '#' + x.mission + ':' + x.title,
                            name: x.title,
                        })),
                ]
                    .filter((x) =>
                        (x.display + ' ' + x.name).toLowerCase().includes(suggest[2].toLowerCase()),
                    )
                    .slice(0, 6)
              : [];
    async function send() {
        if (!body.trim() || busy || blocked || needsConfirm) return;
        setError('');
        setBusy(true);
        try {
            const r = await api('post', {
                thread: tid,
                body,
                mentions: addressed.map((x: any) => x.id),
                refs: links.map((x) => x.display),
                confirm,
                key: crypto.randomUUID(),
            });
            setBody('');
            setPicked([]);
            setRefs([]);
            setConfirm(false);
            if (r.runs?.length && window.matchMedia('(min-width:761px)').matches) {
                setRun(r.runs[0]);
                setDetails(false);
            }
            refresh();
        } catch (e: any) {
            setError(e.message);
        } finally {
            setBusy(false);
        }
    }
    const showRun = (rid: string) => {
        setRun(rid);
        setDetails(false);
    };
    const openThread = (id: string) => {
        setThreads(false);
        selectThread(id);
    };
    const ext = m.threads.filter((x: any) => x.kind === 'external');
    const takeOver = (repo: any) =>
        edit({
            title: 'Take over ' + (repo.read_only ? repo.remote : repo.name),
            op: 'repo.takeover',
            initial: { mission: m.id, name: repo.name, remote: repo.remote, read_only: repo.read_only },
            fields: [{ key: 'connection', label: 'Git connection', type: 'git-access' }],
            submit: 'Use my Git access',
        });
    const readOnlyRepos = m.read_only_repos || [];
    const attach = (remote?: string) =>
        edit({
            title: 'Attach read-only repository',
            op: 'repo.attach',
            initial: { mission: m.id, remote },
            fields: [
                required('remote', 'Repository URL'),
                { key: 'connection', label: 'Git connection', type: 'git-access' },
            ],
            submit: 'Add to mission (read-only)',
        });
    const conflicts = m.repos.filter(
        (r: any) =>
            !r.needs_transfer &&
            [
                'diverged',
                'local edits',
                'unresolved merge',
                'error',
                'unpublished',
                'different branch',
            ].includes(r.status.state),
    );
    const wip = (r: any, fork = false) =>
        edit({
            title: fork ? 'Commit to a WIP branch' : 'Commit WIP',
            op: 'repo.wip',
            initial: { mission: m.id, name: r.name, thread: tid, fork },
            fields: [
                {
                    key: 'summary',
                    label: 'Commit summary',
                    placeholder: 'Generate from recent conversation and changes',
                },
            ],
            submit: fork ? 'Commit and push branch' : 'Commit changes',
        });
    const newThread = () =>
        edit({
            title: 'New thread',
            op: 'thread.create',
            initial: { mission: m.id },
            fields: [required('title', 'Thread title')],
            submit: 'Create thread',
        });
    return (
        <div className="flex min-h-0 min-w-0 flex-1">
            <section className="conversation @container/chat flex min-h-0 min-w-0 flex-1 flex-col [--gutter:clamp(1rem,3vw,2.5rem)]">
                <header className="safe-x grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 max-h-[40dvh] shrink overflow-y-auto pt-4 pb-3 wrap-anywhere @min-[600px]/chat:pt-6 [@media(max-height:480px)]:max-h-[24dvh]">
                    <span className="col-start-1 row-start-1 [@media(max-height:480px)]:row-start-2 inline-flex items-center gap-1.5 font-mono text-[11px] tracking-wide text-accent">
                        <Flag size={14} />
                        {m.id.toUpperCase()}
                    </span>
                    <div className="col-start-2 row-start-1 row-span-2 self-start">
                        <Actions>
                            <IconButton
                                title="Mission details"
                                onClick={() => {
                                    setRun('');
                                    setDetails(!details);
                                }}
                            >
                                <PanelRight />
                            </IconButton>
                            <IconButton
                                title="Edit mission"
                                onClick={() =>
                                    edit({
                                        title: 'Edit mission',
                                        op: 'mission.update',
                                        initial: {
                                            mission: m.id,
                                            title: m.title,
                                            description: m.description,
                                        },
                                        fields: [
                                            required('title', 'Mission title'),
                                            { key: 'description', label: 'Description', type: 'area' },
                                        ],
                                    })
                                }
                            >
                                <PencilLine />
                            </IconButton>
                        </Actions>
                    </div>
                    <h1 className="col-start-1 row-start-2 mt-1 text-[clamp(1.35rem,3cqi,1.9rem)] [@media(max-height:480px)]:row-start-1">
                        {m.title}
                    </h1>
                    {m.description && <p className="col-span-full mt-1.5 text-secondary">{m.description}</p>}
                    <div className="col-span-full mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
                        <label className="relative inline-flex min-w-0 max-w-full items-center [&>i]:pointer-events-none [&>i]:absolute [&>i]:left-2">
                            <StatusDot
                                color={all.statuses.find((s: any) => s.id === m.status)?.color || 'slate'}
                            />
                            <select
                                className="max-w-full cursor-pointer rounded-full border border-line bg-surface py-1 pe-1 ps-5.5 text-xs text-secondary [field-sizing:content] pointer-coarse:min-h-11 pointer-coarse:text-base"
                                aria-label="Mission status"
                                value={m.status}
                                onChange={(e) =>
                                    act('mission.update', { mission: m.id, status: e.target.value })
                                }
                            >
                                {all.statuses.map((s: any) => (
                                    <option key={s.id} value={s.id}>
                                        {s.name}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <Button
                            tone="quiet"
                            onClick={() => {
                                setDetails(true);
                                setRun('');
                            }}
                        >
                            <Users />
                            {members.length} {members.length === 1 ? 'member' : 'members'}
                        </Button>
                        <span className="text-muted/50">·</span>
                        <Button
                            tone="quiet"
                            onClick={() => {
                                setDetails(true);
                                setRun('');
                            }}
                        >
                            <GitBranch />
                            {m.repos.length} {m.repos.length === 1 ? 'repository' : 'repositories'}
                        </Button>
                    </div>
                </header>
                <div className="thread-bar safe-x relative flex min-h-11 shrink-0 items-stretch gap-2 border-y border-line bg-surface/30 @min-[600px]/chat:gap-4 [&>button]:ms-auto [&>button]:self-center">
                    <div className="flex min-w-0 first:max-w-[45%] @min-[720px]/chat:relative">
                        <button
                            className="tab active flex min-w-0 items-center gap-1.5 border-b-2 border-accent px-1 text-xs font-medium text-ink [&>svg]:size-3.5 [&>svg]:shrink-0"
                            aria-expanded={threads}
                            aria-label={t.thread.title}
                            aria-description={t.thread.kind === 'main' ? 'Default thread' : undefined}
                            onClick={() => {
                                setThreads(!threads);
                                setExternal(false);
                            }}
                        >
                            <MessageSquare />
                            <span className="truncate">{t.thread.title}</span>
                            {t.thread.kind === 'main' && (
                                <Star className="default-star size-3! fill-current text-amber-mark">
                                    <title>Default thread</title>
                                </Star>
                            )}
                            <ChevronDown size={13} />
                        </button>
                        {threads && (
                            <ThreadMenu>
                                {m.threads
                                    .filter((x: any) => ['main', 'hosted'].includes(x.kind))
                                    .map((x: any) => (
                                        <RowButton key={x.id} onClick={() => openThread(x.id)}>
                                            <MessageSquare />
                                            {x.title}
                                            {x.kind === 'main' && (
                                                <Star className="default-star size-3! fill-current text-amber-mark">
                                                    <title>Default thread</title>
                                                </Star>
                                            )}
                                            {x.id === tid && <Check />}
                                        </RowButton>
                                    ))}
                                <RowButton onClick={newThread}>
                                    <Plus />
                                    New thread
                                </RowButton>
                                <RowButton
                                    onClick={() =>
                                        edit({
                                            title: 'Rename thread',
                                            op: 'thread.rename',
                                            initial: { thread: tid, title: t.thread.title },
                                            fields: [required('title', 'Title')],
                                        })
                                    }
                                >
                                    <SquarePen />
                                    Rename current thread
                                </RowButton>
                            </ThreadMenu>
                        )}
                    </div>
                    <div className="flex min-w-0 first:max-w-[45%] @min-[720px]/chat:relative">
                        <button
                            className="tab flex min-w-0 items-center gap-1.5 px-1 text-xs text-muted hover:text-ink aria-expanded:text-ink [&>svg]:size-3.5 [&>svg]:shrink-0"
                            aria-expanded={external}
                            onClick={() => {
                                setExternal(!external);
                                setThreads(false);
                            }}
                        >
                            <Terminal />
                            <span className="truncate">External sessions</span>
                            <span className="inline-flex min-w-5 justify-center rounded-md bg-elevated px-1.5 text-[11px] font-medium text-muted tabular-nums">
                                {ext.length}
                            </span>
                        </button>
                        {external && (
                            <ThreadMenu>
                                <strong className="block px-2 py-1.5 text-xs">External sessions</strong>
                                {!ext.length && (
                                    <p className="p-2 text-xs text-muted">
                                        Open this mission locally to capture a session.
                                    </p>
                                )}
                                {ext.slice(0, allExternal ? undefined : 5).map((x: any) => (
                                    <RowButton
                                        key={x.id}
                                        onClick={() => {
                                            openThread(x.id);
                                            setExternal(false);
                                        }}
                                    >
                                        <Terminal />
                                        {x.title}
                                    </RowButton>
                                ))}
                                {ext.length > 5 && (
                                    <RowButton onClick={() => setAllExternal(!allExternal)}>
                                        {allExternal ? 'Show recent' : 'See all'}
                                    </RowButton>
                                )}
                            </ThreadMenu>
                        )}
                    </div>
                    <div className="flex-1" />
                    <IconButton
                        title="Thread subscriptions"
                        onClick={() =>
                            edit({
                                title: 'Thread notifications',
                                op: 'thread.subscribe',
                                initial: { thread: tid, mode: t.subscription },
                                fields: [
                                    choice('mode', 'Notify me about', [
                                        { value: 'participating', label: 'Mentions and my agent runs' },
                                        { value: 'all', label: 'All messages' },
                                        { value: 'muted', label: 'Muted thread activity' },
                                    ]),
                                ],
                            })
                        }
                    >
                        <Bell />
                    </IconButton>
                </div>
                <Timeline
                    thread={tid}
                    messages={t.messages}
                    runs={t.runs}
                    active={active}
                    user={me.id}
                    openRun={showRun}
                />
                {t.thread.kind !== 'external' && (
                    <ChatComposer
                        title={t.thread.title}
                        value={body}
                        disabled={busy || !body.trim() || blocked || needsConfirm}
                        suggestions={candidates}
                        insertPrefix={(prefix) =>
                            setBody(
                                (current) =>
                                    current + (current && !current.endsWith(' ') ? ' ' : '') + prefix,
                            )
                        }
                        change={(text) => {
                            setBody(text);
                            setConfirm(false);
                        }}
                        send={send}
                        pick={(item) => {
                            const str = item.display || '@' + item.name;
                            setBody(body.slice(0, body.lastIndexOf(suggest![1])) + str + ' ');
                            if (item.display) setRefs([...refs, item]);
                            else setPicked([...picked, item]);
                            setConfirm(false);
                        }}
                    >
                        {active
                            .filter((r: any) => !t.messages.some((msg: any) => msg.id === r.trigger))
                            .map((r: any) => (
                                <Button key={r.id} onClick={() => setRun(r.id)}>
                                    <Activity />
                                    {r.agent_name || r.name || 'Agent'} is working
                                </Button>
                            ))}
                        {(m.git_requests || []).map((remote: string) => (
                            <Notice key={remote}>
                                <span>
                                    Git read access requested for <b>{remote}</b>{' '}
                                    <TransportLabel url={remote} />
                                </span>
                                <details className="open:basis-full [&>summary]:inline-flex [&>summary>svg]:size-4 [&>span]:block [&>span]:mt-1 [&>span]:rounded-control [&>span]:bg-sidebar [&>span]:p-2">
                                    <summary
                                        title={gitRequestHelp}
                                        aria-label="About this repository request"
                                    >
                                        <Info />
                                    </summary>
                                    <span>{gitRequestHelp}</span>
                                </details>
                                <Button onClick={() => attach(remote)}>Add to mission (read-only)</Button>
                                <Button onClick={() => act('repo.dismiss', { mission: m.id, remote })}>
                                    Dismiss
                                </Button>
                            </Notice>
                        ))}
                        {[...m.repos, ...readOnlyRepos]
                            .filter((r: any) => r.needs_transfer)
                            .map((r: any) => (
                                <Notice tone="warning" key={r.name}>
                                    <GitBranch />
                                    <span>
                                        Hosted Git access paused for <b>{r.read_only ? r.remote : r.name}</b>.
                                    </span>
                                    <Button onClick={() => takeOver(r)}>Take over</Button>
                                </Notice>
                            ))}
                        {conflicts.map((r: any) => (
                            <Notice tone="warning" key={r.name}>
                                <GitBranch />
                                <span>
                                    <b>{r.name}</b> · {r.status.state}
                                </span>
                                <Button onClick={() => act('repo.sync', { mission: m.id })}>Refresh</Button>
                                {(r.status.dirty || r.status.state === 'diverged') &&
                                    r.status.state !== 'unresolved merge' && (
                                        <Button onClick={() => wip(r, true)}>Commit to WIP branch</Button>
                                    )}
                            </Notice>
                        ))}
                        {fresh.length > 0 && (
                            <Notice>
                                <Users />
                                <span>
                                    Give {fresh.map((x: any) => x.name).join(', ')} access to the entire
                                    mission history?
                                    {fresh.some((x: any) => x.private) &&
                                        ' Everyone in this mission will also be able to use the invited private agent and any secrets the agent has.'}
                                </span>
                                <Button onClick={() => setConfirm(true)}>
                                    {confirm ? 'Approved' : 'Approve'}
                                </Button>
                            </Notice>
                        )}
                        {addedAgent && (
                            <Notice>
                                This thread will include multiple agents. You can also start a separate
                                thread.
                            </Notice>
                        )}
                        {links.length > 0 && (
                            <Notice>
                                Referenced context can be shared with all current and future mission members.
                            </Notice>
                        )}
                        {blocked && (
                            <Notice>
                                Your agent is working. Mention it to steer or{' '}
                                <Button onClick={() => showRun(active[0].id)}>open activity</Button>.
                            </Notice>
                        )}
                        {addressed.some((p: any) => active.some((r: any) => r.agent === p.id)) && (
                            <Notice>This message will steer the active run.</Notice>
                        )}
                        {error && <FieldError>{error}</FieldError>}
                    </ChatComposer>
                )}
            </section>
            {run ? (
                <Working key={run} id={run} close={() => setRun('')} refresh={refresh} />
            ) : (
                details && (
                    <Panel>
                        <PanelHeader>
                            <Layers />
                            <b>Mission details</b>
                            <IconButton title="Close details" onClick={() => setDetails(false)}>
                                <PanelRightClose />
                            </IconButton>
                        </PanelHeader>
                        <PanelBody>
                            <Section
                                title="Repositories"
                                action={
                                    <IconButton
                                        title="Add repository"
                                        onClick={() =>
                                            edit({
                                                title: 'Track a repository',
                                                op: 'repo.add',
                                                initial: { mission: m.id, branch: 'main' },
                                                fields: [
                                                    required('name', 'Checkout directory'),
                                                    required('remote', 'Git remote'),
                                                    {
                                                        key: 'connection',
                                                        label: 'Git connection',
                                                        type: 'git-access',
                                                    },
                                                    required('branch', 'Branch'),
                                                ],
                                            })
                                        }
                                    >
                                        <Plus />
                                    </IconButton>
                                }
                            >
                                {!m.repos.length && !readOnlyRepos.length && (
                                    <p className="text-sm text-muted">No repositories attached.</p>
                                )}
                                {m.repos.map((r: any) => (
                                    <div
                                        className="grid min-w-0 gap-2 border-b border-line py-2 last:border-0 [&>strong]:flex [&>strong]:items-center [&>strong]:gap-2 [&_svg]:size-4"
                                        key={r.name}
                                    >
                                        <strong>
                                            <GitBranch />
                                            {r.name}
                                        </strong>
                                        <small>
                                            {r.recovery || r.branch} ·{' '}
                                            {r.needs_transfer
                                                ? 'Needs transfer'
                                                : r.status.state || 'Preparing'}
                                            {r.contributor_name && ' · Contributed by ' + r.contributor_name}{' '}
                                            <TransportLabel url={r.upstream} />
                                        </small>
                                        {r.status.error && <FieldError>{r.status.error}</FieldError>}
                                        <Actions>
                                            <Button onClick={() => act('repo.sync', { mission: m.id })}>
                                                Refresh
                                            </Button>
                                            <Button onClick={() => wip(r)}>Commit WIP</Button>
                                            <Button disabled={r.needs_transfer} onClick={() => wip(r, true)}>
                                                WIP branch
                                            </Button>
                                            <Button
                                                disabled={r.needs_transfer || !r.connection}
                                                onClick={() =>
                                                    act('repo.push', { mission: m.id, name: r.name })
                                                }
                                            >
                                                Push
                                            </Button>
                                            <Button onClick={() => takeOver(r)}>Take over</Button>
                                            {!r.needs_transfer && me.id === r.contributor && (
                                                <Button
                                                    onClick={() =>
                                                        act('repo.withdraw', { mission: m.id, name: r.name })
                                                    }
                                                >
                                                    Withdraw my access
                                                </Button>
                                            )}
                                            {r.recovery && !r.needs_transfer && (
                                                <Button
                                                    onClick={() =>
                                                        act('repo.return', { mission: m.id, name: r.name })
                                                    }
                                                >
                                                    Return to {r.branch}
                                                </Button>
                                            )}
                                        </Actions>
                                    </div>
                                ))}
                            </Section>
                            <Section
                                title="Read-only repositories"
                                action={
                                    <IconButton title="Attach read-only repository" onClick={() => attach()}>
                                        <Plus />
                                    </IconButton>
                                }
                            >
                                {readOnlyRepos.map((r: any) => (
                                    <div
                                        className="grid min-w-0 gap-2 border-b border-line py-2 last:border-0 [&>strong]:flex [&>strong]:items-center [&>strong]:gap-2 [&_svg]:size-4"
                                        key={r.name}
                                    >
                                        <strong>{r.remote}</strong>
                                        <small>
                                            {r.needs_transfer ? 'Needs transfer' : 'Read-only'}
                                            {r.contributor_name &&
                                                ' · Contributed by ' + r.contributor_name}{' '}
                                            <TransportLabel url={r.upstream} />
                                        </small>
                                        <Actions>
                                            <Button onClick={() => takeOver(r)}>Take over</Button>
                                            {!r.needs_transfer && me.id === r.contributor && (
                                                <Button
                                                    onClick={() =>
                                                        act('repo.withdraw', { mission: m.id, name: r.name })
                                                    }
                                                >
                                                    Withdraw my access
                                                </Button>
                                            )}
                                            <Button
                                                onClick={() =>
                                                    act('repo.remove', { mission: m.id, name: r.name })
                                                }
                                            >
                                                Detach
                                            </Button>
                                        </Actions>
                                    </div>
                                ))}
                            </Section>
                            <Section
                                title="Members"
                                action={
                                    <IconButton
                                        title="Add member"
                                        onClick={() =>
                                            edit({
                                                title: 'Grant mission access',
                                                op: 'member.add',
                                                initial: { mission: m.id },
                                                fields: [
                                                    choice(
                                                        'principal',
                                                        'Person, group, or agent',
                                                        options([
                                                            ...all.people,
                                                            ...all.groups,
                                                            ...agents.filter((a: any) => a.introduce),
                                                        ]),
                                                    ),
                                                    {
                                                        key: 'confirm',
                                                        type: 'checkbox',
                                                        when: 'principal',
                                                        values: agents
                                                            .filter((a: any) => a.private)
                                                            .map((a: any) => a.id),
                                                        required: true,
                                                        label: 'Give all mission members use of this private agent and any secrets the agent has',
                                                    },
                                                ],
                                                submit: 'Grant access to history',
                                            })
                                        }
                                    >
                                        <Plus />
                                    </IconButton>
                                }
                            >
                                {membershipNotice && <p role="status">{membershipNotice}</p>}
                                {members.map((p) => (
                                    <div
                                        className="flex flex-wrap items-center gap-2 py-1 text-sm [&>small]:ml-auto"
                                        key={p.id}
                                    >
                                        <Avatar name={p.name} small agent={p.kind === 'agent'} />
                                        <span>{p.name}</span>
                                        <small>{p.kind}</small>
                                        {p.kind !== 'agent' && (
                                            <Button
                                                onClick={async () => {
                                                    const result = await act('member.remove', {
                                                        mission: m.id,
                                                        principal: p.id,
                                                    });
                                                    if (result)
                                                        setMembershipNotice(
                                                            p.name +
                                                                ' removed.' +
                                                                (result.remaining?.length
                                                                    ? ' Access continues through ' +
                                                                      result.remaining.join(', ') +
                                                                      '.'
                                                                    : '') +
                                                                (result.retained?.length
                                                                    ? ' Other grants keep access for ' +
                                                                      result.retained
                                                                          .map((person: any) => person.name)
                                                                          .join(', ') +
                                                                      '.'
                                                                    : ''),
                                                        );
                                                }}
                                            >
                                                Remove
                                            </Button>
                                        )}
                                    </div>
                                ))}
                            </Section>
                            <SecretsPanel target={m.id} />
                            <Section title="Local workspace">
                                <code>rally open '#{m.id}'</code>
                            </Section>
                        </PanelBody>
                    </Panel>
                )
            )}
        </div>
    );
}
