import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { api, confirmMembershipChange } from './api';
import type { Form } from './forms';
import { Auth } from './auth';
import { Editor } from './editor';
import { Brand } from './components/identity';
import { IconButton } from './components/controls';
import { Notice, Shell, TopBar } from './components/layout';
import { Sidebar } from './sidebar';
import { Mission } from './mission';
import { MissionsPage } from './missions';
import { InboxPage } from './inbox';
import { SearchDialog } from './search';
import { Manage } from './manage';
import { SettingsPage } from './settings';
import { newPlaceForm, type Kind } from './place';
import { anyThreadPath, go, inApp, legacy, parse, placePath, threadPath } from './route';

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
    models: [],
    voice: {},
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
        [search, setSearch] = useState(false);
    const [run, setRun] = useState(''),
        [details, setDetails] = useState(false),
        [server, setServer] = useState<any>(null);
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
            ['models', 'models.list'],
            ['voice', 'voice.settings'],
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
    // Administrators hear when the configuration file is invalid or awaits a restart
    useEffect(() => {
        if (!me?.owner && !me?.admin) return;
        const check = () =>
            api('server.status')
                .then(setServer)
                .catch(() => {});
        check();
        const timer = setInterval(check, 60_000);
        return () => clearInterval(timer);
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
    const showing =
        page === 'Mission' && m?.id === mid && t?.thread?.mission === mid && (!tid || t.thread.id === tid);
    useEffect(() => {
        let lastAddress: string | undefined;
        function route() {
            const old = legacy(location.hash);
            if (old) history.replaceState(null, '', old);
            setForm(history.state?.rallyForm || null);
            // An open form adds ?form= to the address it was opened from
            const query = new URLSearchParams(location.search);
            query.delete('form');
            const address = location.pathname + '?' + query;
            if (address === lastAddress) return;
            lastAddress = address;
            const r = parse(location);
            setSidebar(false);
            setDetails(false);
            setPage(r.page);
            if (r.page !== 'Mission') {
                setTid('');
                setMid('');
                return;
            }
            setRun(r.run ?? '');
            setFocusMessage(r.message ?? 0);
            setTid(r.thread ?? '');
            if (r.place) setMid(r.place);
            else
                api('thread.show', { thread: r.thread })
                    .then((x) => {
                        if (location.pathname + '?' + query === address) setMid(x.thread.mission);
                    })
                    .catch((e) => setError(e.message));
        }
        if (me) route();
        window.addEventListener('popstate', route);
        return () => window.removeEventListener('popstate', route);
    }, [me]);
    // The service worker asks which thread is on screen before notifying about it
    const viewing = useRef('');
    viewing.current = showing && !(m.kind === 'workspace' && !tid) ? t.thread.id : '';
    useEffect(() => {
        const answer = (e: MessageEvent) => {
            if (e.data?.type === 'viewing') e.ports[0]?.postMessage(viewing.current);
        };
        navigator.serviceWorker?.addEventListener('message', answer);
        return () => navigator.serviceWorker?.removeEventListener('message', answer);
    }, []);
    // Links into the app, such as references in messages, move within it instead of reloading
    useEffect(() => {
        function follow(e: MouseEvent) {
            const link = (e.target as Element).closest?.('a');
            if (
                !link ||
                link.target ||
                link.origin !== location.origin ||
                !inApp(link.pathname) ||
                e.defaultPrevented ||
                e.button ||
                e.metaKey ||
                e.ctrlKey ||
                e.shiftKey ||
                e.altKey
            )
                return;
            e.preventDefault();
            go(link.pathname + link.search);
        }
        document.addEventListener('click', follow);
        return () => document.removeEventListener('click', follow);
    }, []);
    // Address the open place by its kind, so a bot chat reached by an old or generic link reads /bots/…
    useEffect(() => {
        if (!showing || form) return;
        const canonical = tid ? threadPath(m, t.thread) : placePath(m);
        if (location.pathname !== canonical)
            history.replaceState(history.state, '', canonical + location.search);
    });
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
    const nav = (path: string) => {
        setSidebar(false);
        go(path);
    };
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
        setSidebar(false);
        go(location.pathname + '?form=' + encodeURIComponent(next.op!), { rallyForm: next });
    };
    const newMission = (topic?: string, kind: Kind = 'mission') =>
        openForm(newPlaceForm(kind, all, topic ? { topic } : {}));
    const shell = useMemo(
        () => ({ openNavigation: () => setSidebar(true), search: () => setSearch(true) }),
        [],
    );
    if (me === undefined)
        return (
            <main className="safe-x grid min-h-dvh place-items-center bg-canvas">
                <Brand />
            </main>
        );
    if (!me) return <Auth done={auth} />;
    return (
        <Shell.Provider value={shell}>
            <div className="flex h-dvh w-full overflow-hidden bg-canvas">
                <Sidebar
                    open={sidebar}
                    close={() => setSidebar(false)}
                    page={page}
                    userName={me.name}
                    topics={all.topics}
                    statuses={all.statuses}
                    missions={all.missions}
                    missionId={mid}
                    threadId={m?.kind === 'workspace' && !tid ? undefined : t?.thread?.id}
                    currentMission={m}
                    revision={rev}
                    unread={all.inbox.filter((item: any) => !item.seen).length}
                    server={server}
                    newMission={newMission}
                    search={() => setSearch(true)}
                />
                <main className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                    {error && (
                        <Notice
                            tone="danger"
                            className="absolute inset-x-3 top-[calc(3.75rem+env(safe-area-inset-top))] z-30 mx-auto max-w-xl flex-nowrap! justify-between bg-canvas! shadow-panel"
                            role="alert"
                        >
                            {error}
                            <IconButton title="Dismiss error" onClick={() => setError('')}>
                                <X />
                            </IconButton>
                        </Notice>
                    )}
                    <div className={form ? 'hidden' : 'contents'}>
                        {showing ? (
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
                                nav={nav}
                                run={run}
                                setRun={setRun}
                                details={details}
                                setDetails={setDetails}
                            />
                        ) : page === 'Mission' ? (
                            <>
                                <TopBar>
                                    <span className="h-4 w-40 animate-pulse rounded bg-elevated motion-reduce:animate-none" />
                                </TopBar>
                                <p role="status" className="sr-only">
                                    Loading…
                                </p>
                            </>
                        ) : page === 'Missions' ? (
                            <MissionsPage all={all} newMission={newMission} refresh={refresh} />
                        ) : page === 'Inbox' ? (
                            <InboxPage
                                inbox={all.inbox}
                                places={all.missions}
                                read={(id) => act('inbox.read', id ? { id: String(id) } : {})}
                            />
                        ) : page === 'Settings' ? (
                            <SettingsPage
                                data={all}
                                user={me}
                                edit={openForm}
                                act={act}
                                revision={rev}
                                server={server}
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
                                if (form.op === 'mission.create')
                                    go(placePath({ id: result.id, kind: form.initial?.kind }), null, true);
                                else if (form.op === 'thread.create')
                                    go(anyThreadPath(result.id), null, true);
                                else history.back();
                            }}
                        />
                    )}
                </main>
                {search && (
                    <SearchDialog
                        places={all.missions}
                        fail={setError}
                        onDialog={onDialog}
                        close={() => setSearch(false)}
                    />
                )}
            </div>
        </Shell.Provider>
    );
}
