import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
    Bot,
    ChevronRight,
    Inbox,
    Library,
    MessagesSquare,
    Plus,
    Search,
    Settings,
    SquarePen,
    Webhook,
} from 'lucide-react';
import { IconButton, RowButton, RowLink } from './components/controls';
import { Avatar, Brand, StatusDot } from './components/identity';
import { MissionNav, type ThreadSummary } from './mission-nav';
import { kindOf, type Kind, type Place } from './place';
import { pagePath, placePath, threadPath } from './route';
import { ServerBadge, serverNotice } from './settings';
import type { Data } from './api';

const navigation = [
    ['Inbox', Inbox],
    ['Agents', Bot],
    ['Skills', Library],
    ['Routines', Webhook],
] as const;

type Mission = Place & { status?: string };
type SidebarProps = {
    topics: { slug: string; name: string }[];
    statuses: { id: string; color: string }[];
    missions: Mission[];
    currentMission: { id: string; threads: ThreadSummary[] } | null;
    missionId: string;
    threadId?: string;
    revision: number;
    page: string;
    userName: string;
    unread: number;
    server?: Data | null;
    open: boolean;
    newMission: (topic?: string, kind?: Kind) => void;
    search: () => void;
    close: () => void;
};

// A section of places; `href` makes its heading lead to the full catalogue
function Group({
    title,
    add,
    href,
    current,
    children,
}: {
    title: string;
    add: () => void;
    href?: string;
    current?: boolean;
    children: ReactNode;
}) {
    return (
        <section className="group/section">
            <header className="flex h-7 items-center justify-between ps-2.5 pe-0.5 pointer-coarse:h-11">
                <h2 className="text-xs font-medium text-muted">
                    {href ? (
                        <a
                            className="-mx-1.5 rounded-md px-1.5 py-0.5 hover:bg-hover hover:text-ink aria-[current]:bg-selection aria-[current]:text-ink"
                            title={'All ' + title.toLowerCase()}
                            aria-current={current ? 'page' : undefined}
                            href={href}
                        >
                            {title}
                        </a>
                    ) : (
                        title
                    )}
                </h2>
                <IconButton
                    className="size-6! opacity-0 group-hover/section:opacity-100 focus-visible:opacity-100 pointer-coarse:size-11! pointer-coarse:opacity-100 [&>svg]:size-3.5!"
                    title={'New ' + title.toLowerCase().replace(/s$/, '')}
                    onClick={add}
                >
                    <Plus />
                </IconButton>
            </header>
            <div className="grid grid-cols-[minmax(0,1fr)] gap-px">{children}</div>
        </section>
    );
}

export function Sidebar({
    topics,
    statuses,
    missions,
    currentMission,
    missionId,
    threadId,
    revision,
    page,
    userName,
    unread,
    server,
    open,
    newMission,
    search,
    close,
}: SidebarProps) {
    const [collapsed, setCollapsed] = useState<string[]>([]);
    const places = useRef<HTMLDivElement>(null);
    // Reveal the open place when it was reached from elsewhere, such as search or the inbox
    useEffect(() => {
        places.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
    }, [missionId, threadId]);
    const of = (kind: Kind) => missions.filter((row) => kindOf(row) === kind);
    const current = (row: Mission) => page === 'Mission' && missionId === row.id;
    const tree = (row: Mission, icon: ReactNode) => (
        <MissionNav
            key={row.id}
            mission={row}
            icon={icon}
            active={current(row)}
            thread={threadId}
            revision={revision}
            focusedThreads={currentMission?.id === row.id ? currentMission.threads : undefined}
            href={placePath(row)}
            threadHref={(thread) => threadPath(row, thread)}
        />
    );
    const mission = (row: Mission) =>
        tree(row, <StatusDot color={statuses.find((s) => s.id === row.status)?.color} />);
    const empty = (label: string, kind: Kind) => (
        <RowButton className="text-muted" onClick={() => newMission(undefined, kind)}>
            <Plus />
            {label}
        </RowButton>
    );
    const bots = of('bot'),
        workspaces = of('workspace'),
        standalone = of('mission').filter((row) => !row.topic);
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
                className="safe-top fixed inset-y-0 left-0 z-40 flex min-h-0 w-72 max-w-[85vw] shrink-0 flex-col border-r border-line bg-sidebar px-2 pb-[env(safe-area-inset-bottom)] ps-[max(.5rem,env(safe-area-inset-left))] max-workspace:invisible max-workspace:-translate-x-full max-workspace:transition-[translate,visibility] max-workspace:data-[open=true]:visible max-workspace:data-[open=true]:translate-x-0 [@media(max-height:480px)]:overflow-y-auto workspace:static workspace:w-[clamp(14rem,18vw,16.5rem)] motion-reduce:transition-none"
            >
                <div className="flex h-13 shrink-0 items-center justify-between ps-2">
                    <a
                        className="inline-flex items-center gap-2 rounded-control text-[15px] font-semibold tracking-tight [&>img]:size-6 [&>img]:rounded-md"
                        href={pagePath('Missions')}
                    >
                        <Brand />
                        Rally
                    </a>
                    <IconButton title="New mission" onClick={() => newMission()}>
                        <SquarePen />
                    </IconButton>
                </div>
                <button
                    className="mb-2 flex min-h-8 w-full items-center gap-2 rounded-control border border-line bg-surface px-2.5 text-[13px] text-muted hover:border-control hover:text-secondary pointer-coarse:min-h-11 [&>svg]:size-4"
                    aria-label="Search"
                    onClick={search}
                >
                    <Search />
                    Search
                    <kbd className="ml-auto font-sans text-[11px] text-muted/80">⌘K</kbd>
                </button>
                <nav className="grid grid-cols-[minmax(0,1fr)] gap-px" aria-label="Workspace">
                    {navigation.map(([name, Icon]) => (
                        <RowLink
                            key={name}
                            aria-current={page === name ? 'page' : undefined}
                            href={pagePath(name)}
                        >
                            <Icon />
                            {name}
                            {name === 'Inbox' && unread > 0 && (
                                <span className="ms-auto inline-flex min-w-5 justify-center rounded-full bg-accent/15 px-1.5 text-[11px] font-semibold text-accent tabular-nums">
                                    {unread}
                                </span>
                            )}
                        </RowLink>
                    ))}
                </nav>
                <div
                    ref={places}
                    className="-mx-2 mt-4 min-h-12 flex-1 space-y-4 overflow-y-auto overscroll-contain px-2 pb-3 [@media(max-height:480px)]:flex-none [@media(max-height:480px)]:overflow-visible"
                >
                    <Group title="Bot chats" add={() => newMission(undefined, 'bot')}>
                        {bots.map((row) => (
                            <RowLink
                                key={row.id}
                                title={row.title}
                                aria-current={current(row) ? 'page' : undefined}
                                href={placePath(row)}
                            >
                                <Avatar small agent name={row.title} />
                                <span className="truncate">{row.title}</span>
                            </RowLink>
                        ))}
                        {!bots.length && empty('Start a bot chat', 'bot')}
                    </Group>
                    <Group title="Workspaces" add={() => newMission(undefined, 'workspace')}>
                        {workspaces.map((row) => tree(row, <MessagesSquare />))}
                        {!workspaces.length && empty('Create a workspace', 'workspace')}
                    </Group>
                    <Group
                        title="Missions"
                        add={() => newMission()}
                        href={pagePath('Missions')}
                        current={page === 'Missions'}
                    >
                        {topics.map((topic) => {
                            const rows = of('mission').filter((row) => row.topic === topic.slug);
                            const expanded = !collapsed.includes(topic.slug);
                            return (
                                <div key={topic.slug} className="group/topic">
                                    <div className="flex min-w-0 items-center">
                                        <RowButton
                                            compact
                                            className="text-muted! [&>svg]:transition-transform aria-expanded:[&>svg]:rotate-90 motion-reduce:[&>svg]:transition-none"
                                            aria-expanded={expanded}
                                            onClick={() =>
                                                setCollapsed(
                                                    expanded
                                                        ? [...collapsed, topic.slug]
                                                        : collapsed.filter((x) => x !== topic.slug),
                                                )
                                            }
                                        >
                                            <ChevronRight />
                                            <span className="truncate font-medium">{topic.name}</span>
                                            <small
                                                className="ms-auto text-[11px] tabular-nums"
                                                title="Missions"
                                            >
                                                {rows.length}
                                            </small>
                                        </RowButton>
                                        <IconButton
                                            className="size-6! opacity-0 group-hover/topic:opacity-100 focus-visible:opacity-100 pointer-coarse:size-11! pointer-coarse:opacity-100 [&>svg]:size-3.5!"
                                            title={'New mission in ' + topic.name}
                                            onClick={() => newMission(topic.slug)}
                                        >
                                            <Plus />
                                        </IconButton>
                                    </div>
                                    {expanded && (
                                        <div className="grid grid-cols-[minmax(0,1fr)] gap-px">
                                            {rows.map(mission)}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                        {standalone.map(mission)}
                        {!of('mission').length && empty('Create a mission', 'mission')}
                    </Group>
                </div>
                <a
                    className="profile -mx-2 flex min-h-13 shrink-0 items-center gap-2.5 border-t border-line px-4 py-2.5 text-[13px] hover:bg-elevated"
                    aria-current={page === 'Settings' ? 'page' : undefined}
                    href={pagePath('Settings')}
                >
                    <Avatar small name={userName} />
                    <b className="truncate font-medium">{userName}</b>
                    <ServerBadge status={server} className="ml-auto" />
                    <Settings className={(serverNotice(server) ? '' : 'ml-auto ') + 'size-4 text-muted'} />
                </a>
            </aside>
        </>
    );
}
