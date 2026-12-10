import { useCallback, useSyncExternalStore } from 'react';

// Unsent composer text, keyed by where it will be sent. Drafts survive switching
// conversations and reloading, so dictation can finish into the draft it started in.
const prefix = 'rally.draft.';
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
    listeners.add(listener);
    const external = (e: StorageEvent) => e.key?.startsWith(prefix) && listener();
    addEventListener('storage', external);
    return () => {
        listeners.delete(listener);
        removeEventListener('storage', external);
    };
}

export function readDraft(key: string) {
    return localStorage.getItem(prefix + key) ?? '';
}

export function writeDraft(key: string, text: string) {
    if (text) localStorage.setItem(prefix + key, text);
    else localStorage.removeItem(prefix + key);
    listeners.forEach((listener) => listener());
}

// Places text at an offset in a draft, spaced from its neighbours
export function insertDraft(key: string, at: number, text: string) {
    const draft = readDraft(key);
    const offset = Math.min(at, draft.length);
    const before = draft.slice(0, offset),
        after = draft.slice(offset);
    const lead = before && !/\s$/.test(before) ? ' ' : '';
    const trail = after && !/^\s/.test(after) ? ' ' : '';
    writeDraft(key, before + lead + text + trail + after);
}

export function useDraft(key: string) {
    const text = useSyncExternalStore(subscribe, () => readDraft(key));
    const set = useCallback(
        (next: string | ((current: string) => string)) =>
            writeDraft(key, typeof next === 'function' ? next(readDraft(key)) : next),
        [key],
    );
    return [text, set] as const;
}
