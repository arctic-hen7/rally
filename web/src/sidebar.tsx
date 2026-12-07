import { useState } from 'react';
import {
    Bot,
    ChevronDown,
    ChevronRight,
    Flag,
    Inbox,
    Library,
    Plus,
    Search,
    Settings,
    SquarePen,
    Webhook,
} from 'lucide-react';
import { IconButton, RowButton } from './components/controls';
import { Avatar, Brand } from './components/identity';
import { MissionNav, type ThreadSummary } from './mission-nav';

const navigation = [
    ['Inbox', Inbox],
    ['Missions', Flag],
    ['Agents', Bot],
    ['Skills', Library],
    ['Routines', Webhook],
] as const;

type SidebarProps = {
    topics: { slug: string; name: string }[];
    missions: { id: string; title: string; topic: string; kind?: string; private?: boolean }[];
    currentMission: { id: string; threads: ThreadSummary[] } | null;
    missionId: string;
    threadId?: string;
    revision: number;
    page: string;
    userName: string;
    unread: number;
    open: boolean;
    nav: (address: string) => void;
    newMission: (topic?: string, kind?: string) => void;
    newTopic: () => void;
    search: () => void;
    close: () => void;
};

export function Sidebar({
    topics,
    missions,
    currentMission,
    missionId,
    threadId,
    revision,
    page,
    userName,
    unread,
    open,
    nav,
    newMission,
    newTopic,
    search,
    close,
}: SidebarProps) {
    const [collapsed, setCollapsed] = useState<string[]>([]);
    return (
        <>
            {open && (
                <button
                    className="fixed inset-0 z-30 bg-black/50 backdrop-blur-[2px] workspace:hidden"
                    aria-label="Close sidebar"
                    onClick={close}
                />
            )}
            <aside
                data-open={open}
                className="safe-top fixed inset-y-0 left-0 z-40 flex min-h-0 w-64 shrink-0 flex-col border-r border-line bg-sidebar px-3 pb-[env(safe-area-inset-bottom)] ps-[max(.75rem,env(safe-area-inset-left))] max-workspace:invisible max-workspace:-translate-x-full max-workspace:transition-[translate,visibility] max-workspace:data-[open=true]:visible max-workspace:data-[open=true]:translate-x-0 [@media(max-height:480px)]:overflow-y-auto workspace:static workspace:w-[clamp(13rem,18vw,16rem)] motion-reduce:transition-none"
            >
                <div className="my-2 flex min-h-12 shrink-0 items-center justify-between px-2">
                    <button
                        className="inline-flex items-center gap-2.5 text-xl font-semibold tracking-tight"
                        onClick={() => nav('Missions')}
                    >
                        <Brand />
                        Rally
                    </button>
                    <IconButton title="New mission" onClick={() => newMission()}>
                        <SquarePen />
                    </IconButton>
                </div>
                <button
                    className="mb-3 flex min-h-9 w-full items-center gap-2 rounded-control border border-line bg-surface px-2.5 text-[13px] text-muted hover:bg-elevated pointer-coarse:min-h-11 [&>svg]:size-4"
                    onClick={search}
                >
                    <Search />
                    Search <kbd className="ml-auto rounded border border-line px-1.5 text-[10px]">⌘ K</kbd>
                </button>
                <nav className="grid gap-0.5" aria-label="Workspace">
                    {navigation.map(([name, Icon]) => (
                        <RowButton
                            key={name}
                            className="font-medium"
                            aria-current={page === name ? 'page' : undefined}
                            onClick={() => nav(name)}
                        >
                            <Icon />
                            {name}
                            {name === 'Inbox' && unread > 0 && (
                                <span className="inline-flex min-w-5 justify-center rounded-md bg-elevated px-1.5 text-[11px] font-medium text-muted tabular-nums">
                                    {unread}
                                </span>
                            )}
                        </RowButton>
                    ))}
                </nav>
                <div className="mt-6 flex items-center justify-between px-2 text-xs font-medium text-muted">
                    <span>Topics</span>
                    <IconButton title="New topic" onClick={newTopic}>
                        <Plus />
                    </IconButton>
                </div>
                <div className="min-h-12 flex-1 overflow-y-auto overscroll-contain [@media(max-height:480px)]:flex-none [@media(max-height:480px)]:overflow-visible">
                    {topics.map((topic) => (
                        <div key={topic.slug}>
                            <div className="flex min-w-0 items-center">
                                <RowButton
                                    compact
                                    aria-expanded={!collapsed.includes(topic.slug)}
                                    onClick={() =>
                                        setCollapsed(
                                            collapsed.includes(topic.slug)
                                                ? collapsed.filter((x) => x !== topic.slug)
                                                : [...collapsed, topic.slug],
                                        )
                                    }
                                >
                                    {collapsed.includes(topic.slug) ? <ChevronRight /> : <ChevronDown />}
                                    <span className="inline-block size-2 shrink-0 rounded-[3px] bg-violet-mark" />
                                    <span className="truncate">{topic.name}</span>
                                    <code
                                        className="max-w-16 truncate font-mono text-[10px] text-muted"
                                        title={topic.slug.toUpperCase()}
                                    >
                                        ({topic.slug.toUpperCase()})
                                    </code>
                                    <small
                                        className="ml-auto text-[11px] tabular-nums text-muted"
                                        title="Missions"
                                    >
                                        {
                                            missions.filter(
                                                (row) =>
                                                    row.topic === topic.slug &&
                                                    (row.kind ?? 'mission') === 'mission',
                                            ).length
                                        }
                                    </small>
                                </RowButton>
                                <IconButton
                                    title={'New mission in ' + topic.name}
                                    onClick={() => newMission(topic.slug)}
                                >
                                    <Plus />
                                </IconButton>
                            </div>
                            {!collapsed.includes(topic.slug) &&
                                missions
                                    .filter(
                                        (m) => m.topic === topic.slug && (m.kind ?? 'mission') === 'mission',
                                    )
                                    .map((row) => (
                                        <MissionNav
                                            key={row.id}
                                            mission={row}
                                            active={page === 'Mission' && missionId === row.id}
                                            thread={threadId}
                                            revision={revision}
                                            focusedThreads={
                                                page === 'Mission' && currentMission?.id === row.id
                                                    ? currentMission.threads
                                                    : undefined
                                            }
                                            openMission={(id) => nav('mission/' + id)}
                                            openThread={(id) => nav('thread/' + id)}
                                        />
                                    ))}
                        </div>
                    ))}
                    {(['workspace', 'bot'] as const).map((kind) => (
                        <section key={kind}>
                            <div className="mt-4 flex items-center justify-between px-2 text-xs font-medium text-muted">
                                {kind === 'bot' ? 'Bot chats' : 'Workspaces'}
                                <IconButton
                                    title={kind === 'bot' ? 'New bot chat' : 'New workspace'}
                                    onClick={() => newMission(undefined, kind)}
                                >
                                    <Plus />
                                </IconButton>
                            </div>
                            {missions
                                .filter((row) => row.kind === kind)
                                .map((row) => (
                                    <MissionNav
                                        key={row.id}
                                        mission={row}
                                        active={missionId === row.id}
                                        thread={threadId}
                                        revision={revision}
                                        focusedThreads={
                                            currentMission?.id === row.id ? currentMission.threads : undefined
                                        }
                                        openMission={(id) => nav('mission/' + id)}
                                        openThread={(id) => nav('thread/' + id)}
                                    />
                                ))}
                        </section>
                    ))}
                </div>
                <button
                    className="profile -mx-3 mt-2 flex min-h-13 shrink-0 items-center gap-2.5 border-t border-line px-4 py-2.5 text-[13px] hover:bg-elevated"
                    onClick={() => nav('Settings')}
                >
                    <Avatar small name={userName} />
                    <b className="truncate">{userName}</b>
                    <Settings className="ml-auto size-4 text-muted" />
                </button>
            </aside>
        </>
    );
}
