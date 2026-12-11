import { Timeline, ChatComposer } from './chat';
import { gitRequestHelp, TransportLabel } from './git-routing';
import { AccessRequest, ModelPicker, type ModelChoice } from './chat-options';
import { MissionDetails } from './mission-details';
import { useEffect, useRef, useState } from 'react';
import { Menu } from './components/menu';
import {
    Activity,
    Bell,
    Check,
    ChevronDown,
    FolderOpen,
    GitBranch,
    GitFork,
    Info,
    LockKeyhole,
    MessageSquare,
    PanelRight,
    PencilLine,
    Plus,
    SquarePen,
    Star,
    Terminal,
    Users,
    X,
} from 'lucide-react';
import { api } from './api';
import { choice, required } from './forms';
import { Avatar, StatusDot } from './components/identity';
import { IconButton, Button, RowButton, RowLink } from './components/controls';
import { Crumb, FieldError, Notice, Panel, PanelHeader, TopBar } from './components/layout';
import { When } from './components/time';
import { Working } from './work';
import { composerPlaceholder, kindOf, nounsFor, placeKey } from './place';
import { pagePath, placePath, threadPath } from './route';
import { useDraft } from './drafts';
import { LiveButton, LiveCall } from './live';

const live = ['working', 'queued', 'interrupted', 'stopping', 'continuing'];
const desktop = () => window.matchMedia('(min-width:761px)').matches;

export function Mission({
    m,
    t,
    all,
    me,
    edit,
    act,
    refresh,
    nav,
    run,
    setRun,
    details,
    setDetails,
    focusMessage,
    overview = false,
    sidePane = false,
}: any) {
    const [picked, setPicked] = useState<any[]>([]),
        [refs, setRefs] = useState<any[]>([]),
        [approved, setApproved] = useState(''),
        [settled, setSettled] = useState(''),
        [held, setHeld] = useState<Record<string, ModelChoice>>({}),
        [error, setError] = useState(''),
        [busy, setBusy] = useState(false);
    const [members, setMembers] = useState<any[]>([]);
    const [sides, setSides] = useState<{ id: string; title: string }[]>([]);
    const [side, setSide] = useState('');
    const [invite, setInvite] = useState('');
    const tid = t.thread.id;
    const [body, setBody] = useDraft('thread:' + tid);
    const [call, setCall] = useState<{ id: string; name: string } | null>(null);
    const kind = kindOf(m);
    const nouns = nounsFor(m);
    const chat = kind !== 'mission';
    const label = nouns.conversation;
    const writable = t.thread.kind !== 'external' && (!chat || t.thread.creator === me.id);
    const openThread = (thread: { id: string; kind?: string }) => nav(threadPath(m, thread));
    useEffect(() => {
        setCall(null);
        setPicked([]);
        setRefs([]);
        setApproved('');
        setHeld({});
        setError('');
        setSide('');
        setSides([]);
        setInvite('');
    }, [tid]);
    async function fork(ephemeral: boolean) {
        const r = await act(ephemeral ? 'thread.side' : 'thread.fork', { thread: tid });
        if (!r) return;
        if (!ephemeral) return openThread(r);
        setSides((prev) => [...prev, { id: r.id, title: 'Side chat ' + (prev.length + 1) }]);
        setSide(r.id);
    }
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
    const sessionAgents = t.participants.filter((p: any) => p.id.startsWith('a_'));
    const agents = chat
        ? sessionAgents
        : [
              ...sessionAgents,
              ...all.agents.filter(
                  (a: any) =>
                      !sessionAgents.some((p: any) => p.id === a.id) &&
                      (a.introduce || members.some((m) => m.id === a.id)),
              ),
          ];
    const agentName = sessionAgents[0]?.name ?? all.agents.find((a: any) => a.id === m.agent)?.name;
    const mentionable = [
        ...agents.map((x: any) => ({ ...x, kind: 'agent' })),
        ...(kind === 'bot' ? [] : all.people),
    ];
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
    // Agents this message brings into the conversation, with any model chosen for them
    const joining = addressed
        .filter((x: any) => x.kind === 'agent' && !sessionAgents.some((p: any) => p.id === x.id))
        .map((x: any) => ({ ...x, ...held[x.id] }));
    const active = t.runs.filter((r: any) => live.includes(r.status));
    // Live voice reaches the agents taking part here, while they aren't already working
    const talkers = all.voice?.provider
        ? sessionAgents.map((a: any) => ({
              ...a,
              busy: t.runs.some((r: any) => r.agent === a.id && [...live, 'waiting'].includes(r.status)),
          }))
        : [];
    const observed = useRef('');
    useEffect(() => {
        const latest = active[0]?.id;
        if (!chat && latest && latest !== observed.current && desktop()) {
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
    const targets = addressed.length ? addressed : single ? sessionAgents : [];
    const steer = targets.some((p: any) =>
        active.some((r: any) => r.agent === p.id && r.status === 'working'),
    );
    const fresh = addressed.filter((p: any) => !members.some((x) => x.id === p.id));
    // Approval covers exactly these newcomers, so editing the message keeps it until they change
    const newcomers = fresh.map((p: any) => p.id).join();
    const confirm = !!newcomers && approved === newcomers;
    const needsConfirm = !!newcomers && !confirm;
    // An approval lingers briefly to acknowledge it, then leaves the composer
    useEffect(() => {
        if (!confirm) return;
        const timer = setTimeout(() => setSettled(newcomers), 1200);
        return () => clearTimeout(timer);
    }, [confirm, newcomers]);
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
    async function send(steering = steer) {
        if (!body.trim() || busy || !writable || needsConfirm) return;
        setError('');
        setBusy(true);
        try {
            const r = await api('post', {
                thread: tid,
                body,
                mentions: addressed.map((x: any) => x.id),
                refs: links.map((x) => x.display),
                models: Object.fromEntries(joining.filter((x) => held[x.id]).map((x) => [x.id, held[x.id]])),
                confirm,
                share: confirm && m.private,
                steer: steering,
                key: crypto.randomUUID(),
            });
            setBody('');
            setPicked([]);
            setRefs([]);
            setApproved('');
            setHeld({});
            if (!chat && r.runs?.length && desktop()) {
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
    const showDetails = () => {
        setRun('');
        setDetails(true);
    };
    const toggleDetails = () => {
        setRun('');
        setDetails(!details || !!run);
    };
    const conversations = m.threads.filter((x: any) => x.kind !== 'working');
    const ext = conversations.filter((x: any) => x.kind === 'external');
    const takeOver = (repo: any) =>
        edit({
            title: 'Take over ' + (repo.read_only ? repo.remote : repo.name),
            op: 'repo.takeover',
            initial: { mission: m.id, name: repo.name, remote: repo.remote, read_only: repo.read_only },
            fields: [{ key: 'connection', label: 'Git connection', type: 'git-access' }],
            submit: 'Use my Git access',
        });
    const attachFolder = () =>
        edit({
            title: 'Attach folder',
            op: 'folder.add',
            initial: { mission: m.id, path: '' },
            fields: [{ key: 'folder', label: 'Folder', type: 'folder' }],
            submit: 'Attach to ' + nouns.place,
        });
    const takeOverFolder = (f: any) =>
        edit({
            title: 'Take over ' + f.name,
            op: 'folder.takeover',
            initial: { mission: m.id, name: f.name },
            fields: [
                {
                    key: 'confirm',
                    type: 'checkbox',
                    required: true,
                    label: `Let every present and future member here, and their agents, ${f.writable ? 'read and change' : 'read'} this directory using my access to ${f.folder_name}`,
                },
            ],
            submit: 'Use my folder access',
        });
    const attach = (remote?: string) =>
        edit({
            title: 'Attach read-only repository',
            op: 'repo.attach',
            initial: { mission: m.id, remote },
            fields: [
                required('remote', 'Repository URL'),
                { key: 'connection', label: 'Git connection', type: 'git-access' },
            ],
            submit: 'Add to ' + nouns.place + ' (read-only)',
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
    const newThread = async () => {
        if (chat) {
            const result = await act('thread.create', { mission: m.id });
            if (result) openThread(result);
        } else
            edit({
                title: 'New thread',
                op: 'thread.create',
                initial: { mission: m.id },
                fields: [required('title', 'Thread title')],
                submit: 'Create thread',
            });
    };
    const editMission = () =>
        edit({
            title: 'Edit mission',
            op: 'mission.update',
            initial: { mission: m.id, title: m.title, description: m.description },
            fields: [
                required('title', 'Mission title'),
                { key: 'description', label: 'Description', type: 'area' },
            ],
        });
    const subscribe = () =>
        edit({
            title: (chat ? 'Chat' : 'Thread') + ' notifications',
            op: 'thread.subscribe',
            initial: { thread: tid, mode: t.subscription },
            fields: [
                choice('mode', 'Notify me about', [
                    { value: 'participating', label: 'Mentions and my agent runs' },
                    { value: 'all', label: 'All messages' },
                    { value: 'muted', label: `Muted ${label} activity` },
                ]),
            ],
        });
    const shareNotice = invite && (
        <Notice tone="warning">
            Inviting another person gives admins and invited users access to the history.
            <Button
                onClick={async () => {
                    if (
                        await act('member.add', {
                            mission: m.id,
                            principal: invite,
                            share: true,
                            confirm: true,
                        })
                    )
                        setInvite('');
                }}
            >
                Make non-private and invite
            </Button>
            <Button onClick={() => setInvite('')}>Cancel</Button>
        </Notice>
    );
    const lock = m.private && kind !== 'bot' && (
        <LockKeyhole aria-label="Private" className="size-3.5 shrink-0 text-muted" />
    );
    // Forks of a bot chat aren't in the sidebar, so the title switches between them
    const otherChats = conversations.filter((x: any) => x.id !== tid);
    const title =
        kind === 'bot' ? (
            <>
                {t.thread.kind !== 'main' && <Crumb href={placePath(m)}>{m.title}</Crumb>}
                <Avatar small agent name={m.title} />
                <h1>{t.thread.kind === 'main' ? m.title : t.thread.title}</h1>
                {agentName && t.thread.kind === 'main' && (
                    <span className="truncate max-sm:hidden">@{agentName}</span>
                )}
                {otherChats.length > 0 && (
                    <Menu
                        label="Conversations"
                        trigger={(props) => (
                            <IconButton title="Other conversations" className="size-7!" {...props}>
                                <ChevronDown />
                            </IconButton>
                        )}
                    >
                        {(close) =>
                            conversations.map((x: any) => (
                                <RowLink key={x.id} href={threadPath(m, x)} onClick={close}>
                                    {x.kind === 'main' ? <Star /> : <GitFork />}
                                    <span className="truncate">{x.kind === 'main' ? m.title : x.title}</span>
                                    {x.id === tid && <Check className="ms-auto text-accent!" />}
                                </RowLink>
                            ))
                        }
                    </Menu>
                )}
            </>
        ) : kind === 'workspace' ? (
            overview ? (
                <>
                    <h1>{m.title}</h1>
                    {lock}
                </>
            ) : (
                <>
                    <Crumb href={placePath(m)}>{m.title}</Crumb>
                    <h1>{t.thread.title}</h1>
                </>
            )
        ) : (
            <>
                <Crumb href={pagePath('Missions')}>Missions</Crumb>
                {m.topic && <Crumb>{all.topics.find((x: any) => x.slug === m.topic)?.name ?? m.topic}</Crumb>}
                <code className="shrink-0 text-xs text-secondary">{placeKey(m.id)}</code>
            </>
        );
    const actions = (
        <>
            {!overview && (
                <IconButton title={(chat ? 'Chat' : 'Thread') + ' notifications'} onClick={subscribe}>
                    <Bell />
                </IconButton>
            )}
            {!overview && (
                <Menu
                    label={'Fork ' + label}
                    className="[&>.popover]:end-0 [&>.popover]:w-56"
                    trigger={(props) => (
                        <IconButton title={'Fork ' + label} {...props}>
                            <GitFork />
                        </IconButton>
                    )}
                >
                    {(close) => (
                        <>
                            <RowButton
                                onClick={() => {
                                    close();
                                    fork(true);
                                }}
                            >
                                Ephemeral side chat
                            </RowButton>
                            <RowButton
                                onClick={() => {
                                    close();
                                    fork(false);
                                }}
                            >
                                Fork {label}
                            </RowButton>
                        </>
                    )}
                </Menu>
            )}
            <IconButton title={nouns.details} aria-pressed={details && !run} onClick={toggleDetails}>
                <PanelRight />
            </IconButton>
        </>
    );
    const status = all.statuses.find((s: any) => s.id === m.status);
    return (
        <div className="flex min-h-0 min-w-0 flex-1">
            <section className="conversation @container/chat flex min-h-0 min-w-0 flex-1 flex-col [--gutter:clamp(1rem,3vw,2.5rem)]">
                {!sidePane && <TopBar actions={actions}>{title}</TopBar>}
                {kind === 'mission' && !sidePane && (
                    <div className="max-h-[40dvh] shrink overflow-y-auto border-b border-line [@media(max-height:480px)]:max-h-[24dvh]">
                        <header className="safe-x mx-auto box-content max-w-thread pt-5 pb-1 wrap-anywhere">
                            <div className="flex items-start gap-2">
                                <h1 className="min-w-0 flex-1 text-[clamp(1.25rem,2.6cqi,1.6rem)]">
                                    {m.private && (
                                        <LockKeyhole
                                            aria-label="Private"
                                            className="me-1.5 inline size-4 text-muted"
                                        />
                                    )}
                                    {m.title}
                                </h1>
                                <IconButton title="Edit mission" onClick={editMission}>
                                    <PencilLine />
                                </IconButton>
                            </div>
                            {m.description && <p className="mt-1 text-secondary">{m.description}</p>}
                            <div className="mt-3 flex flex-wrap items-center gap-x-1 gap-y-1 text-muted">
                                <label className="relative me-1 inline-flex min-w-0 max-w-full items-center [&>i]:pointer-events-none [&>i]:absolute [&>i]:left-2.5">
                                    <StatusDot color={status?.color || 'slate'} />
                                    <select
                                        className="max-w-full cursor-pointer rounded-full border border-line bg-surface py-1 pe-2 ps-6 text-xs text-secondary hover:border-control [field-sizing:content] pointer-coarse:min-h-11 pointer-coarse:text-base"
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
                                <Button tone="quiet" className="px-2" onClick={showDetails}>
                                    <Users />
                                    {members.length} {members.length === 1 ? 'member' : 'members'}
                                </Button>
                                <Button tone="quiet" className="px-2" onClick={showDetails}>
                                    <GitBranch />
                                    {m.repos.length} {m.repos.length === 1 ? 'repository' : 'repositories'}
                                </Button>
                                {!!m.folders?.length && (
                                    <Button tone="quiet" className="px-2" onClick={showDetails}>
                                        <FolderOpen />
                                        {m.folders.length} {m.folders.length === 1 ? 'folder' : 'folders'}
                                    </Button>
                                )}
                            </div>
                        </header>
                        <nav
                            aria-label="Threads"
                            className="thread-bar safe-x mx-auto box-content flex min-h-10 max-w-thread items-stretch gap-4"
                        >
                            <Menu
                                label="Threads"
                                className="max-w-[60%]"
                                trigger={(props) => (
                                    <button
                                        className="tab active flex min-w-0 items-center gap-1.5 border-b-2 border-accent px-0.5 text-[13px] font-medium text-ink [&>svg]:size-3.5 [&>svg]:shrink-0"
                                        aria-label={t.thread.title}
                                        aria-description={
                                            t.thread.kind === 'main' ? 'Default thread' : undefined
                                        }
                                        {...props}
                                    >
                                        {t.thread.kind === 'external' ? <Terminal /> : <MessageSquare />}
                                        <span className="truncate">{t.thread.title}</span>
                                        {t.thread.kind === 'main' && (
                                            <Star className="default-star size-3! fill-current text-amber-mark">
                                                <title>Default thread</title>
                                            </Star>
                                        )}
                                        <ChevronDown className="text-muted" />
                                    </button>
                                )}
                            >
                                {(close) => (
                                    <>
                                        {conversations
                                            .filter((x: any) => ['main', 'hosted'].includes(x.kind))
                                            .map((x: any) => (
                                                <RowLink key={x.id} href={threadPath(m, x)} onClick={close}>
                                                    <MessageSquare />
                                                    <span className="truncate">{x.title}</span>
                                                    {x.kind === 'main' && (
                                                        <Star className="default-star size-3! fill-current text-amber-mark!">
                                                            <title>Default thread</title>
                                                        </Star>
                                                    )}
                                                    {x.id === tid && (
                                                        <Check className="ms-auto text-accent!" />
                                                    )}
                                                </RowLink>
                                            ))}
                                        <hr className="my-1 border-line" />
                                        <RowButton
                                            onClick={() => {
                                                close();
                                                newThread();
                                            }}
                                        >
                                            <Plus />
                                            New thread
                                        </RowButton>
                                        <RowButton
                                            onClick={() => {
                                                close();
                                                edit({
                                                    title: 'Rename thread',
                                                    op: 'thread.rename',
                                                    initial: { thread: tid, title: t.thread.title },
                                                    fields: [required('title', 'Title')],
                                                });
                                            }}
                                        >
                                            <SquarePen />
                                            Rename current thread
                                        </RowButton>
                                    </>
                                )}
                            </Menu>
                            <ExternalSessions sessions={ext} href={(x) => threadPath(m, x)} />
                        </nav>
                    </div>
                )}
                {overview ? (
                    <div className="safe-x flex-1 overflow-auto">
                        <div className="mx-auto max-w-thread py-6">
                            {m.description && <p className="mb-6 text-secondary">{m.description}</p>}
                            <header className="mb-2 flex items-center justify-between gap-2">
                                <h2 className="text-sm font-semibold">Chats</h2>
                                <Button tone="primary" onClick={newThread}>
                                    <Plus />
                                    New chat
                                </Button>
                            </header>
                            <div className="grid gap-px">
                                {conversations.map((x: any) => (
                                    <RowLink key={x.id} className="py-2.5" href={threadPath(m, x)}>
                                        {x.kind === 'external' ? <Terminal /> : <MessageSquare />}
                                        <span className="truncate text-sm text-ink">{x.title}</span>
                                        {x.creator && x.creator !== me.id && (
                                            <small className="truncate">
                                                {all.people.find((p: any) => p.id === x.creator)?.name}
                                            </small>
                                        )}
                                        <When className="ms-auto" date={x.created} />
                                    </RowLink>
                                ))}
                            </div>
                            {shareNotice}
                        </div>
                    </div>
                ) : (
                    <>
                        <Timeline
                            key={tid}
                            focusMessage={focusMessage}
                            more={t.more}
                            inline={chat}
                            writable={writable}
                            thread={tid}
                            messages={t.messages}
                            runs={t.runs}
                            active={active}
                            user={me.id}
                            openRun={showRun}
                            empty={
                                kind === 'bot'
                                    ? `Ask ${m.title} anything. This conversation keeps going, so it can pick up where you left off.`
                                    : chat
                                      ? 'Send a message to start this chat.'
                                      : 'Send a message or mention an agent in this mission.'
                            }
                        />
                        {call ? (
                            <LiveCall thread={tid} agent={call} end={() => setCall(null)} />
                        ) : (
                            writable && (
                                <ChatComposer
                                    dictation={all.voice?.dictation ? 'thread:' + tid : undefined}
                                    live={
                                        talkers.some((a: any) => !a.busy) && (
                                            <LiveButton agents={talkers} start={setCall} />
                                        )
                                    }
                                    placeholder={composerPlaceholder(m, t.thread, agentName)}
                                    value={body}
                                    disabled={busy || !body.trim() || !writable || needsConfirm}
                                    suggestions={candidates}
                                    mentions={kind !== 'bot'}
                                    insertPrefix={(prefix) =>
                                        setBody(
                                            (current) =>
                                                current +
                                                (current && !current.endsWith(' ') ? ' ' : '') +
                                                prefix,
                                        )
                                    }
                                    change={setBody}
                                    send={() => send()}
                                    queue={steer ? () => send(false) : undefined}
                                    options={
                                        <>
                                            <IconButton
                                                title={'Attach repository to ' + nouns.place}
                                                onClick={() => attach()}
                                            >
                                                <GitBranch />
                                            </IconButton>
                                            <ModelPicker
                                                key={tid}
                                                thread={tid}
                                                models={all.models}
                                                agents={[...sessionAgents, ...joining]}
                                                mentioned={addressed.map((p) => p.id)}
                                                held={joining.map((x) => x.id)}
                                                hold={(agent, choice) =>
                                                    setHeld((c) => ({ ...c, [agent]: choice }))
                                                }
                                                changed={refresh}
                                            />
                                            {!!sides.length && (
                                                <select
                                                    aria-label="Side chats"
                                                    className="rounded-control bg-transparent px-2 py-1 text-[13px] text-muted hover:bg-hover"
                                                    value={side}
                                                    onChange={(e) => setSide(e.target.value)}
                                                >
                                                    <option value="">Side chats</option>
                                                    {sides.map((x) => (
                                                        <option value={x.id} key={x.id}>
                                                            {x.title}
                                                        </option>
                                                    ))}
                                                </select>
                                            )}
                                        </>
                                    }
                                    pick={(item) => {
                                        const str = item.display || '@' + item.name;
                                        setBody(body.slice(0, body.lastIndexOf(suggest![1])) + str + ' ');
                                        if (item.display) setRefs([...refs, item]);
                                        else setPicked([...picked, item]);
                                    }}
                                    footer={!m.private && 'Admins and invited users can see all messages.'}
                                >
                                    {shareNotice}
                                    {(t.requests || [])
                                        .filter((q: any) => q.dispatcher === me.id)
                                        .map((q: any) => (
                                            <AccessRequest
                                                key={q.id}
                                                request={q}
                                                label={label}
                                                decide={(decision) =>
                                                    act('access.decide', { request: q.id, decision })
                                                }
                                            />
                                        ))}
                                    {t.held && (
                                        <Notice>
                                            Loop budget reached.
                                            <Button
                                                onClick={() =>
                                                    act('loop.continue', { thread: tid, message: t.held })
                                                }
                                            >
                                                Allow next message
                                            </Button>
                                        </Notice>
                                    )}
                                    {!chat &&
                                        active
                                            .filter(
                                                (r: any) =>
                                                    !t.messages.some((msg: any) => msg.id === r.trigger),
                                            )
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
                                            <details className="open:basis-full [&>summary]:inline-flex [&>summary>svg]:size-4 [&>span]:mt-1 [&>span]:block [&>span]:rounded-control [&>span]:bg-sidebar [&>span]:p-2">
                                                <summary
                                                    title={gitRequestHelp}
                                                    aria-label="About this repository request"
                                                >
                                                    <Info />
                                                </summary>
                                                <span>{gitRequestHelp}</span>
                                            </details>
                                            <Button onClick={() => attach(remote)}>
                                                Add to {nouns.place} (read-only)
                                            </Button>
                                            <Button
                                                onClick={() => act('repo.dismiss', { mission: m.id, remote })}
                                            >
                                                Dismiss
                                            </Button>
                                        </Notice>
                                    ))}
                                    {[...m.repos, ...(m.read_only_repos || [])]
                                        .filter((r: any) => r.needs_transfer)
                                        .map((r: any) => (
                                            <Notice tone="warning" key={r.name}>
                                                <GitBranch />
                                                <span>
                                                    Hosted Git access paused for{' '}
                                                    <b>{r.read_only ? r.remote : r.name}</b>.
                                                </span>
                                                <Button onClick={() => takeOver(r)}>Take over</Button>
                                            </Notice>
                                        ))}
                                    {(m.folders || [])
                                        .filter((f: any) => f.needs_transfer)
                                        .map((f: any) => (
                                            <Notice tone="warning" key={'folder-' + f.name}>
                                                <FolderOpen />
                                                <span>
                                                    Folder access paused for <b>{f.name}</b>.
                                                </span>
                                                <Button onClick={() => takeOverFolder(f)}>Take over</Button>
                                            </Notice>
                                        ))}
                                    {conflicts.map((r: any) => (
                                        <Notice tone="warning" key={r.name}>
                                            <GitBranch />
                                            <span>
                                                <b>{r.name}</b> · {r.status.state}
                                            </span>
                                            <Button onClick={() => act('repo.sync', { mission: m.id })}>
                                                Refresh
                                            </Button>
                                            {(r.status.dirty || r.status.state === 'diverged') &&
                                                r.status.state !== 'unresolved merge' && (
                                                    <Button onClick={() => wip(r, true)}>
                                                        Commit to WIP branch
                                                    </Button>
                                                )}
                                        </Notice>
                                    ))}
                                    {needsConfirm || (confirm && settled !== newcomers) ? (
                                        <Notice data-leaving={confirm || undefined}>
                                            <Users />
                                            <span>
                                                Give {fresh.map((x: any) => x.name).join(', ')} access to the
                                                entire {nouns.place} history?
                                                {fresh.some((x: any) => x.private) &&
                                                    ` Everyone in this ${nouns.place} will also be able to use the invited private agent and any secrets the agent has.`}
                                            </span>
                                            <Button disabled={confirm} onClick={() => setApproved(newcomers)}>
                                                {confirm ? (
                                                    <>
                                                        <Check />
                                                        Approved
                                                    </>
                                                ) : m.private && fresh.some((p) => p.kind !== 'agent') ? (
                                                    'Make non-private and invite'
                                                ) : (
                                                    'Approve'
                                                )}
                                            </Button>
                                        </Notice>
                                    ) : null}
                                    {addedAgent && (
                                        <Notice>
                                            This {label} will include multiple agents. You can also start a
                                            separate {label}.
                                        </Notice>
                                    )}
                                    {links.length > 0 && (
                                        <Notice>
                                            Referenced context can be shared with all current and future{' '}
                                            {nouns.place} members.
                                        </Notice>
                                    )}
                                    {error && <FieldError>{error}</FieldError>}
                                </ChatComposer>
                            )
                        )}
                        {!writable && kind === 'workspace' && !sidePane && (
                            <div className="safe-x safe-bottom flex justify-center pt-2">
                                <Button onClick={() => fork(false)}>
                                    <GitFork />
                                    Fork chat
                                </Button>
                            </div>
                        )}
                    </>
                )}
            </section>
            {side && !sidePane && (
                <SideConversation
                    {...{ m, all, me, edit, act, refresh, nav }}
                    id={side}
                    tick={t}
                    close={() => setSide('')}
                />
            )}
            {run && !chat ? (
                <Working
                    key={run}
                    id={run}
                    close={() => setRun('')}
                    refresh={refresh}
                    dictation={all.voice?.dictation}
                />
            ) : (
                details && (
                    <MissionDetails
                        {...{
                            m,
                            t,
                            all,
                            me,
                            edit,
                            act,
                            overview,
                            writable,
                            members,
                            agents,
                            invite,
                            setInvite,
                        }}
                        {...{ attach, takeOver, attachFolder, takeOverFolder, wip }}
                        close={() => setDetails(false)}
                    />
                )
            )}
        </div>
    );
}

function ExternalSessions({ sessions, href }: { sessions: any[]; href: (thread: any) => string }) {
    const [all, setAll] = useState(false);
    return (
        <Menu
            label="External sessions"
            className="max-w-[45%]"
            trigger={(props) => (
                <button
                    className="tab flex min-w-0 items-center gap-1.5 px-0.5 text-[13px] text-muted hover:text-ink aria-expanded:text-ink [&>svg]:size-3.5 [&>svg]:shrink-0"
                    {...props}
                >
                    <Terminal />
                    <span className="truncate">External sessions</span>
                    <span className="inline-flex min-w-5 justify-center rounded-md bg-elevated px-1.5 text-[11px] font-medium tabular-nums">
                        {sessions.length}
                    </span>
                </button>
            )}
        >
            {(close) => (
                <>
                    {!sessions.length && (
                        <p className="p-2 text-xs text-muted">
                            Open this mission locally to capture a session.
                        </p>
                    )}
                    {sessions.slice(0, all ? undefined : 5).map((x: any) => (
                        <RowLink key={x.id} href={href(x)} onClick={close}>
                            <Terminal />
                            <span className="truncate">{x.title}</span>
                        </RowLink>
                    ))}
                    {sessions.length > 5 && (
                        <RowButton onClick={() => setAll(!all)}>{all ? 'Show recent' : 'See all'}</RowButton>
                    )}
                </>
            )}
        </Menu>
    );
}

function SideConversation({ id, tick, close, ...props }: any) {
    const [thread, setThread] = useState<any>(),
        [run, setRun] = useState(''),
        [details, setDetails] = useState(false),
        [error, setError] = useState('');
    useEffect(() => {
        let live = true;
        api('thread.show', { thread: id })
            .then((r) => {
                if (live) setThread(r);
            })
            .catch((e) => {
                if (live) setError(e.message);
            });
        return () => {
            live = false;
        };
    }, [id, tick]);
    return (
        <Panel className="workspace:w-[min(42vw,36rem)]">
            <PanelHeader>
                <GitFork />
                Side chat
                <IconButton title="Close side chat" onClick={close}>
                    <X />
                </IconButton>
            </PanelHeader>
            {error && <FieldError>{error}</FieldError>}
            {thread?.thread.id === id && (
                <Mission
                    {...props}
                    t={thread}
                    run={run}
                    setRun={setRun}
                    details={details}
                    setDetails={setDetails}
                    sidePane
                />
            )}
        </Panel>
    );
}
