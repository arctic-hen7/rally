import { useCallback, useEffect, useState } from 'react';
import {
    Bell,
    Check,
    ChevronRight,
    Flag,
    Inbox,
    LockKeyhole,
    Menu,
    MessageSquare,
    Plus,
    Search,
    X,
} from 'lucide-react';
import { api, confirmMembershipChange } from './api';
import { choice, type Form, options, required } from './forms';
import { Auth } from './auth';
import { Editor } from './editor';
import { Brand, StatusDot } from './components/identity';
import { IconButton, Button, RowButton, Select } from './components/controls';
import { EmptyState, Page, PageHeader, Notice } from './components/layout';
import { Modal } from './components/dialog';
import { Sidebar } from './sidebar';
import { Mission } from './mission';
import { Manage } from './manage';
import { SettingsPage } from './settings';

const empty = {
    topics: [],
    statuses: [],
    missions: [],
    agents: [],
    people: [],
    skills: [],
    routines: [],
    groups: [],
    inbox: [],
};
export default function App({ onDialog }: { onDialog?: (node: HTMLDialogElement | null) => void }) {
    const [me, setMe] = useState<any>(undefined),
        [all, setAll] = useState<any>(empty),
        [page, setPage] = useState('Missions'),
        [mid, setMid] = useState(''),
        [tid, setTid] = useState(''),
        [focusMessage, setFocusMessage] = useState(0),
        [m, setMission] = useState<any>(null),
        [t, setThread] = useState<any>(null);
    const [rev, setRev] = useState(0),
        [tick, setTick] = useState(0),
        [error, setError] = useState(''),
        [form, setForm] = useState<Form | null>(null),
        [sidebar, setSidebar] = useState(false),
        [search, setSearch] = useState(false),
        [q, setQ] = useState(''),
        [hits, setHits] = useState<any[]>([]),
        [scope, setScope] = useState(''),
        [searching, setSearching] = useState(false);
    const [run, setRun] = useState(''),
        [details, setDetails] = useState(false);
    const refresh = useCallback(() => {
        setRev((n) => n + 1);
        setTick((n) => n + 1);
    }, []);
    const auth = () =>
        api('whoami')
            .then(setMe)
            .catch(() => setMe(null));
    useEffect(() => {
        auth();
        if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
    }, []);
    useEffect(() => {
        if (!me) return;
        let live = true;
        const entries = [
            ['topics', 'topic.list'],
            ['statuses', 'status.list'],
            ['missions', 'mission.list'],
            ['agents', 'agent.list'],
            ['people', 'people.list'],
            ['skills', 'skill.list'],
            ['routines', 'routine.list'],
            ['groups', 'group.list'],
            ['inbox', 'inbox.list'],
        ];
        Promise.all(entries.map(async ([key, op]) => [key, await api(op)] as const))
            .then((pairs) => {
                if (live) setAll(Object.fromEntries(pairs));
            })
            .catch((e) => setError(e.message));
        return () => {
            live = false;
        };
    }, [me, rev]);
    useEffect(() => {
        if (!me) return;
        const es = new EventSource('/events');
        let timer: any;
        es.onmessage = () => {
            if (!timer)
                timer = setTimeout(() => {
                    setTick((n) => n + 1);
                    api('inbox.list')
                        .then((inbox) => setAll((d: any) => ({ ...d, inbox })))
                        .catch(() => {});
                    timer = null;
                }, 180);
        };
        return () => {
            es.close();
            clearTimeout(timer);
        };
    }, [me]);
    useEffect(() => {
        let lastAddress: string | undefined;
        function route() {
            const address = location.hash.split('?')[0];
            setForm(history.state?.rallyForm || null);
            if (address === lastAddress) return;
            lastAddress = address;
            const [kind, key, detail, rid] = address
                .slice(1)
                .split('?')[0]
                .split('/')
                .map(decodeURIComponent);
            setSidebar(false);
            setDetails(false);
            setRun(detail === 'run' ? rid : '');
            setFocusMessage(detail === 'message' ? Number(rid) : 0);
            if (kind === 'thread' && key) {
                setPage('Mission');
                setTid(key);
                api('thread.show', { thread: key })
                    .then((x) => {
                        if (location.hash.split('?')[0] === address) setMid(x.thread.mission);
                    })
                    .catch((e) => setError(e.message));
            } else if (kind === 'mission' && key) {
                setPage('Mission');
                setMid(key);
                setTid('');
            } else {
                setPage(
                    ['Inbox', 'Agents', 'Skills', 'Routines', 'Settings'].includes(kind) ? kind : 'Missions',
                );
                setTid('');
                setMid('');
            }
        }
        if (me) route();
        window.addEventListener('hashchange', route);
        return () => window.removeEventListener('hashchange', route);
    }, [me]);
    useEffect(() => {
        if (!mid || page !== 'Mission') return;
        let current = true;
        (async () => {
            const mission = await api('mission.show', { mission: mid });
            const id = tid || mission.threads.find((t: any) => t.kind === 'main').id;
            const thread = await api('thread.show', { thread: id });
            if (current && thread.thread.mission === mid) {
                setMission(mission);
                setThread(thread);
            }
        })().catch((e) => {
            if (current) {
                setMission(null);
                setThread(null);
                setError(e.message);
            }
        });
        return () => {
            current = false;
        };
    }, [mid, tid, tick, page]);
    useEffect(() => {
        if (
            !t ||
            page !== 'Mission' ||
            t.thread.mission !== mid ||
            (tid && t.thread.id !== tid) ||
            (m?.kind === 'workspace' && !tid)
        )
            return;
        const thread = t.thread.id;
        const last = t.messages.at(-1)?.id;
        function seen() {
            if (document.visibilityState !== 'visible' || !document.hasFocus() || !last) return;
            api('thread.seen', { thread, message: last })
                .then(() => api('inbox.list'))
                .then((inbox) => setAll((d: any) => ({ ...d, inbox })))
                .catch(() => {});
        }
        seen();
        window.addEventListener('focus', seen);
        document.addEventListener('visibilitychange', seen);
        return () => {
            window.removeEventListener('focus', seen);
            document.removeEventListener('visibilitychange', seen);
        };
    }, [page, mid, tid, m?.kind, t?.thread.id, t?.messages.at(-1)?.id]);
    useEffect(() => {
        function key(e: KeyboardEvent) {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
                e.preventDefault();
                setSearch((s) => !s);
            }
        }
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    }, []);
    useEffect(() => {
        if (!search || !q.trim()) {
            setHits([]);
            return;
        }
        let current = true;
        setSearching(true);
        const timer = setTimeout(
            () =>
                api('search', { query: q, mission: scope })
                    .then((r) => {
                        if (current) setHits(r);
                    })
                    .catch((e) => setError(e.message))
                    .finally(() => {
                        if (current) setSearching(false);
                    }),
            180,
        );
        return () => {
            current = false;
            clearTimeout(timer);
        };
    }, [search, q, scope]);
    const nav = (s: string) => {
        setSidebar(false);
        location.hash = s;
    };
    const selectMission = (id: string) => nav('mission/' + id);
    const selectThread = (id: string) => nav('thread/' + id);
    const act = async (op: string, d: any) => {
        try {
            if (!(await confirmMembershipChange(op, d))) return;
            const r = await api(op, d);
            refresh();
            return r;
        } catch (e: any) {
            setError(e.message);
        }
    };
    const openForm = (next: Form) => {
        const from = location.hash.split('?')[0] || '#' + page;
        history.pushState({ rallyForm: next }, '', from + '?form=' + encodeURIComponent(next.op!));
        setSidebar(false);
        window.dispatchEvent(new HashChangeEvent('hashchange'));
    };
    const newTopic = () =>
        openForm({
            title: 'New topic',
            op: 'topic.create',
            fields: [required('name', 'Topic name'), required('slug', 'Mission key prefix')],
            submit: 'Create topic',
        });
    const newMission = (topic?: string, kind = 'mission') => {
        const label = kind === 'bot' ? 'bot chat' : kind;
        openForm({
            title: 'New ' + label,
            op: 'mission.create',
            fields: [
                required('title', 'Title'),
                ...(kind === 'mission'
                    ? []
                    : [choice('agent', 'Agent', options(all.agents.filter((a: any) => a.introduce)))]),
                ...(kind === 'mission' && all.topics.length
                    ? [
                          {
                              key: 'topic',
                              label: 'Topic',
                              options: [{ value: '', label: 'No topic' }, ...options(all.topics, 'slug')],
                          },
                      ]
                    : []),
                { key: 'repos', label: 'Repositories', type: 'repositories' },
                { key: 'description', label: 'Description', type: 'area' },
                ...(kind === 'bot' ? [] : [{ key: 'private', label: 'Private', type: 'checkbox' }]),
            ],
            initial: {
                kind,
                private: kind !== 'mission',
                ...(topic ? { topic } : {}),
            },
            submit: 'Create ' + label,
        });
    };
    const missions = all.missions.filter((row: any) => (row.kind ?? 'mission') === 'mission');
    const standaloneMissions = missions.filter((row: any) => !row.topic);
    const renderMission = (m: any) => {
        const status = all.statuses.find((s: any) => s.id === m.status);
        return (
            <button
                className="grid w-full grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-1 border-t border-line px-4 py-3 text-left outline-offset-[-3px] hover:bg-surface sm:grid-cols-[minmax(0,1fr)_auto_auto] [&>svg]:col-start-3 [&>svg]:row-start-1 [&>svg]:row-span-2 [&>svg]:size-4 [&>svg]:text-muted sm:[&>svg]:row-span-1"
                key={m.id}
                onClick={() => selectMission(m.id)}
            >
                <span className="contents min-w-0 sm:grid sm:gap-1 [&>strong]:col-span-2 [&>strong]:text-sm [&>strong]:font-medium [&>code]:text-[11px] [&>code]:text-muted">
                    <strong>
                        {m.private && <LockKeyhole className="me-1 inline size-3" aria-label="Private" />}
                        {m.title}
                    </strong>
                    <code>{m.id.toUpperCase()}</code>
                </span>
                {status && (
                    <span className="inline-flex max-w-full items-center gap-1.5 justify-self-start rounded-full border border-line bg-surface px-2 py-0.5 text-xs text-secondary">
                        <StatusDot color={status.color} />
                        {status.name}
                    </span>
                )}
                <ChevronRight />
            </button>
        );
    };
    if (me === undefined)
        return (
            <main className="safe-x grid min-h-dvh place-items-center bg-canvas">
                <Brand />
            </main>
        );
    if (!me) return <Auth done={auth} />;
    return (
        <div className="flex h-dvh w-full overflow-hidden bg-canvas">
            <Sidebar
                open={sidebar}
                close={() => setSidebar(false)}
                page={page}
                userName={me.name}
                topics={all.topics}
                missions={all.missions}
                missionId={mid}
                threadId={t?.thread?.id}
                currentMission={m}
                revision={rev}
                unread={all.inbox.filter((item: any) => !item.seen).length}
                nav={nav}
                newMission={newMission}
                search={() => setSearch(true)}
            />
            <main className="flex min-h-0 min-w-0 flex-1 flex-col">
                <div className="safe-top safe-x flex min-h-[calc(3rem+env(safe-area-inset-top))] shrink-0 items-center gap-2 border-b border-line text-xs text-muted [&>svg]:size-3 [&>svg]:shrink-0 [&>em]:truncate [&>em]:font-mono [&>em]:not-italic max-[420px]:[&>span:first-of-type]:hidden max-[420px]:[&>span:first-of-type+svg]:hidden">
                    <IconButton
                        className="workspace:hidden"
                        title="Open navigation"
                        onClick={() => setSidebar(true)}
                    >
                        <Menu />
                    </IconButton>
                    <span>Rally</span>
                    <ChevronRight />
                    <Button tone="quiet" onClick={() => nav(page === 'Mission' ? 'Missions' : page)}>
                        {page === 'Mission' ? 'Missions' : page}
                    </Button>
                    {page === 'Mission' && (
                        <>
                            <ChevronRight />
                            <em>{mid.toUpperCase()}</em>
                        </>
                    )}
                    <span className="flex-1" />
                    <IconButton title="Search missions" onClick={() => setSearch(true)}>
                        <Search />
                    </IconButton>
                </div>
                {error && (
                    <Notice tone="danger" className="mx-3 mt-2 justify-between" role="alert">
                        {error}
                        <IconButton title="Dismiss error" onClick={() => setError('')}>
                            <X />
                        </IconButton>
                    </Notice>
                )}
                <div className={form ? 'hidden' : 'contents'}>
                    {page === 'Mission' &&
                    m?.id === mid &&
                    t?.thread?.mission === mid &&
                    (!tid || t.thread.id === tid) ? (
                        <Mission
                            key={mid}
                            focusMessage={focusMessage}
                            overview={m.kind === 'workspace' && !tid}
                            m={m}
                            t={t}
                            all={all}
                            me={me}
                            edit={openForm}
                            act={act}
                            refresh={refresh}
                            selectThread={selectThread}
                            run={run}
                            setRun={setRun}
                            details={details}
                            setDetails={setDetails}
                        />
                    ) : page === 'Missions' ? (
                        <Page>
                            <PageHeader title="Missions">
                                <div className="ms-auto flex flex-wrap justify-end gap-2">
                                    <Button tone="quiet" onClick={newTopic}>
                                        New topic
                                    </Button>
                                    <Button tone="primary" onClick={() => newMission()}>
                                        <Plus />
                                        New mission
                                    </Button>
                                </div>
                            </PageHeader>
                            {all.topics.map((topic: any) => {
                                const rows = missions.filter((row: any) => row.topic === topic.slug);
                                return (
                                    <section
                                        className="relative mb-5 overflow-clip rounded-panel border border-line"
                                        key={topic.slug}
                                    >
                                        <details className="group" open>
                                            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 bg-surface px-4 pe-14 text-[13px] [&::-webkit-details-marker]:hidden">
                                                <ChevronRight className="size-4 shrink-0 text-muted group-open:rotate-90" />
                                                <span className="inline-block size-2 shrink-0 rounded-[3px] bg-violet-mark" />
                                                <b>{topic.name}</b>
                                                <span className="inline-flex min-w-5 justify-center rounded-md bg-elevated px-1.5 text-[11px] font-medium text-muted tabular-nums">
                                                    {rows.length}
                                                </span>
                                            </summary>
                                            {rows.map(renderMission)}
                                        </details>
                                        <IconButton
                                            className="absolute top-0 end-2 h-11"
                                            title={'Add mission to ' + topic.name}
                                            onClick={() => newMission(topic.slug)}
                                        >
                                            <Plus />
                                        </IconButton>
                                    </section>
                                );
                            })}
                            {standaloneMissions.length > 0 && (
                                <section
                                    aria-label="Missions without a topic"
                                    className="overflow-clip rounded-panel border border-line [&>button:first-child]:border-t-0"
                                >
                                    {standaloneMissions.map(renderMission)}
                                </section>
                            )}
                            {!missions.length && (
                                <EmptyState icon={<Flag />} title="No missions yet">
                                    <Button onClick={() => newMission()}>Create your first mission</Button>
                                </EmptyState>
                            )}
                        </Page>
                    ) : page === 'Inbox' ? (
                        <Page>
                            <PageHeader title="Inbox">
                                <Button onClick={() => act('inbox.read', {})}>
                                    <Check />
                                    Mark all read
                                </Button>
                            </PageHeader>
                            {!all.inbox.length && (
                                <EmptyState icon={<Inbox />} title="You’re all caught up">
                                    <p>Mentions, agent questions and results appear here.</p>
                                </EmptyState>
                            )}
                            <div className="divide-y divide-line">
                                {all.inbox.map((n: any) => (
                                    <RowButton
                                        data-unread={!n.seen}
                                        className="py-3 data-[unread=true]:bg-accent/5 [&>span]:grid [&>span]:min-w-0 [&>time]:ml-auto [&>time]:shrink-0 [&>time]:text-xs [&>time]:text-muted"
                                        key={n.id}
                                        onClick={() => {
                                            act('inbox.read', { id: String(n.id) });
                                            nav('thread/' + n.thread + (n.run ? '/run/' + n.run : ''));
                                        }}
                                    >
                                        <Bell />
                                        <span>
                                            <b>{n.summary}</b>
                                            <small>
                                                #{n.mission} · {n.title}
                                            </small>
                                        </span>
                                        <time>{new Date(n.created).toLocaleDateString()}</time>
                                    </RowButton>
                                ))}
                            </div>
                        </Page>
                    ) : page === 'Mission' ? (
                        <div className="p-8 text-sm text-muted">Loading mission…</div>
                    ) : page === 'Settings' ? (
                        <SettingsPage
                            data={all}
                            user={me}
                            edit={openForm}
                            act={act}
                            revision={rev}
                            exit={async () => {
                                const registration = await navigator.serviceWorker?.getRegistration();
                                const device = await registration?.pushManager?.getSubscription();
                                if (device) {
                                    await api('device.unsubscribe', { endpoint: device.endpoint });
                                    await device.unsubscribe();
                                }
                                await api('logout', {}, true);
                                setMe(null);
                            }}
                        />
                    ) : (
                        <Manage
                            page={page}
                            data={all}
                            refresh={refresh}
                            user={me}
                            edit={openForm}
                            act={act}
                            revision={rev}
                        />
                    )}
                </div>
                {form && (
                    <Editor
                        key={form.op}
                        form={form}
                        parent={page === 'Mission' ? m?.title || 'mission' : page}
                        changed={refresh}
                        close={() => history.back()}
                        saved={(result) => {
                            if (['mission.create', 'thread.create'].includes(form.op!)) {
                                const target = form.op === 'thread.create' ? 'thread' : 'mission';
                                history.replaceState(null, '', '#' + target + '/' + result.id);
                                window.dispatchEvent(new HashChangeEvent('hashchange'));
                            } else history.back();
                        }}
                    />
                )}
            </main>
            {search && (
                <Modal title="Search" wide onDialog={onDialog} onClose={() => setSearch(false)}>
                    <div className="mx-4 mt-4 flex items-center gap-3 rounded-control border border-control bg-sidebar px-3 focus-within:border-accent [&>svg]:size-4 [&>svg]:text-muted">
                        <Search />
                        <input
                            className="min-h-11 min-w-0 flex-1 bg-transparent text-sm outline-none! placeholder:text-muted pointer-coarse:text-base"
                            autoFocus
                            aria-label="Search decisions, messages, or missions"
                            placeholder="Search decisions, messages, or missions…"
                            value={q}
                            onChange={(e) => setQ(e.target.value)}
                        />
                    </div>
                    <div className="px-4 py-3">
                        <label className="flex items-center gap-2 text-xs text-muted">
                            Search in{' '}
                            <Select value={scope} onChange={(e) => setScope(e.target.value)}>
                                <option value="">All accessible missions</option>
                                {all.missions.map((m: any) => (
                                    <option key={m.id} value={m.id}>
                                        {m.id} · {m.title}
                                    </option>
                                ))}
                            </Select>
                        </label>
                    </div>
                    <div
                        className="max-h-[45dvh] space-y-0.5 overflow-y-auto overscroll-contain px-2 pb-2 [&>p]:px-3 [&>p]:py-2 [&>p]:text-sm [&>p]:text-muted"
                        aria-busy={!!q.trim() && searching}
                    >
                        {all.missions
                            .filter(
                                (m: any) =>
                                    (!scope || scope === m.id) &&
                                    q.trim() &&
                                    (m.title + ' ' + m.id).toLowerCase().includes(q.toLowerCase()),
                            )
                            .map((m: any) => (
                                <RowButton
                                    className="items-start! [&>div]:grid [&>div]:min-w-0 [&_span]:line-clamp-2"
                                    key={m.id}
                                    onClick={() => {
                                        setSearch(false);
                                        selectMission(m.id);
                                    }}
                                >
                                    <Flag />
                                    <div>
                                        <small>{m.id}</small>
                                        <b>{m.title}</b>
                                    </div>
                                </RowButton>
                            ))}
                        {hits.map((h) => (
                            <RowButton
                                className="items-start! [&>div]:grid [&>div]:min-w-0 [&_span]:line-clamp-2"
                                key={h.id}
                                onClick={() => {
                                    setSearch(false);
                                    nav('thread/' + h.thread + '/message/' + h.id);
                                }}
                            >
                                <MessageSquare />
                                <div>
                                    <small>
                                        {h.reference} · {h.author}
                                    </small>
                                    <span>{h.body}</span>
                                </div>
                            </RowButton>
                        ))}
                        {q.trim() && searching && <p role="status">Searching…</p>}
                        {q && !hits.length && !searching && <p>No matching messages.</p>}
                    </div>
                </Modal>
            )}
        </div>
    );
}
