import { useEffect, useState } from 'react';
import { Flag, MessageSquare, Search } from 'lucide-react';
import { api } from './api';
import { RowButton, Select } from './components/controls';
import { Modal } from './components/dialog';
import { placeKey, type Place } from './place';
import { anyThreadPath, placePath, withFocus } from './route';

export function SearchDialog({
    places,
    nav,
    close,
    fail,
    onDialog,
}: {
    places: Place[];
    nav: (address: string) => void;
    close: () => void;
    fail: (message: string) => void;
    onDialog?: (node: HTMLDialogElement | null) => void;
}) {
    const [q, setQ] = useState(''),
        [hits, setHits] = useState<any[]>([]),
        [scope, setScope] = useState(''),
        [searching, setSearching] = useState(false);
    useEffect(() => {
        if (!q.trim()) {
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
                    .catch((e) => fail(e.message))
                    .finally(() => {
                        if (current) setSearching(false);
                    }),
            180,
        );
        return () => {
            current = false;
            clearTimeout(timer);
        };
    }, [q, scope]);
    const open = (address: string) => {
        close();
        nav(address);
    };
    const matches = q.trim()
        ? places.filter(
              (p) =>
                  (!scope || scope === p.id) &&
                  (p.title + ' ' + p.id).toLowerCase().includes(q.toLowerCase()),
          )
        : [];
    return (
        <Modal title="Search" wide onDialog={onDialog} onClose={close}>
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
                    <Select className="w-auto" value={scope} onChange={(e) => setScope(e.target.value)}>
                        <option value="">Everything I can access</option>
                        {places.map((p) => (
                            <option key={p.id} value={p.id}>
                                {p.title}
                            </option>
                        ))}
                    </Select>
                </label>
            </div>
            <div
                className="max-h-[45dvh] space-y-0.5 overflow-y-auto overscroll-contain px-2 pb-2 [&>p]:px-3 [&>p]:py-2 [&>p]:text-sm [&>p]:text-muted"
                aria-busy={!!q.trim() && searching}
            >
                {matches.map((p) => (
                    <RowButton
                        className="items-start! [&>div]:grid [&>div]:min-w-0"
                        key={p.id}
                        onClick={() => open(placePath(p))}
                    >
                        <Flag />
                        <div>
                            <b>{p.title}</b>
                            <small>{placeKey(p.id)}</small>
                        </div>
                    </RowButton>
                ))}
                {hits.map((h) => (
                    <RowButton
                        className="items-start! [&>div]:grid [&>div]:min-w-0 [&_span]:line-clamp-2"
                        key={h.id}
                        onClick={() => open(withFocus(anyThreadPath(h.thread), { message: h.id }))}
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
    );
}
