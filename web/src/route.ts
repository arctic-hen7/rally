import { kindOf, type Kind } from './place';

// Addresses are paths named for what they show: a bot chat lives under /bots,
// never under /missions. Transient focus (a message or run) rides in the query.
export const pages = ['Inbox', 'Missions', 'Agents', 'Skills', 'Routines', 'Settings'] as const;
export type Page = (typeof pages)[number];

const sections: Record<Kind, string> = { mission: 'missions', workspace: 'workspaces', bot: 'bots' };
const conversations: Record<Kind, string> = { mission: 'threads', workspace: 'chats', bot: 'chats' };

export type Route =
    { page: Page } | { page: 'Mission'; place?: string; thread?: string; message?: number; run?: string };

type Place = { id: string; kind?: string };

export const pagePath = (page: Page) => '/' + page.toLowerCase();
export const placePath = (place: Place) => `/${sections[kindOf(place)]}/${encodeURIComponent(place.id)}`;

// Main threads of missions and bots are the place itself; workspace chats always have their own address
export function threadPath(place: Place, thread: { id: string; kind?: string }) {
    const kind = kindOf(place);
    if (kind !== 'workspace' && thread.kind === 'main') return placePath(place);
    return `${placePath(place)}/${conversations[kind]}/${encodeURIComponent(thread.id)}`;
}

// For links that only know a thread; the app replaces it with the thread's own address
export const anyThreadPath = (thread: string) => '/threads/' + encodeURIComponent(thread);

export const withFocus = (path: string, focus: { message?: number; run?: string }) =>
    path +
    (focus.run ? '?run=' + encodeURIComponent(focus.run) : focus.message ? '?message=' + focus.message : '');

export function parse(location: { pathname: string; search: string }): Route {
    const [section, place, , thread] = location.pathname.split('/').slice(1).map(decodeURIComponent);
    const query = new URLSearchParams(location.search);
    const focus = {
        message: Number(query.get('message')) || undefined,
        run: query.get('run') || undefined,
    };
    // /missions is the catalogue and /missions/dev-1 one of its missions
    if (place && section === 'threads') return { page: 'Mission', thread: place, ...focus };
    if (place && Object.values(sections).includes(section))
        return { page: 'Mission', place, thread, ...focus };
    return { page: pages.find((p) => pagePath(p) === '/' + section) ?? 'Missions' };
}

// Whether a same-origin path is one of the app's own, rather than a server route such as /auth
export function inApp(path: string) {
    const section = path.split('/')[1];
    return (
        pages.some((p) => pagePath(p) === '/' + section) ||
        [...Object.values(sections), 'threads'].includes(section)
    );
}

// Earlier versions addressed everything in the hash, as in #mission/dev-1 or
// #thread/th_1/run/run_1. Keep those links, bookmarks and notifications working.
export function legacy(hash: string) {
    const [kind, key, detail, value] = hash.slice(1).split('?')[0].split('/').map(decodeURIComponent);
    if (kind === 'mission' && key) return '/missions/' + encodeURIComponent(key);
    if (kind === 'thread' && key)
        return withFocus(anyThreadPath(key), detail === 'run' ? { run: value } : { message: Number(value) });
    const page = pages.find((p) => p === kind);
    return page ? pagePath(page) : null;
}

// Move to an address within the app; the shell routes on popstate
export function go(path: string, state: unknown = null, replace = false) {
    history[replace ? 'replaceState' : 'pushState'](state, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
}
