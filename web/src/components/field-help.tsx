import { useEffect, useState, type ReactNode } from 'react';
import { Info } from 'lucide-react';

export function FieldHelp({ id, label, children }: { id: string; label: string; children: ReactNode }) {
    const [hint, setHint] = useState<'preview' | 'pinned' | null>(null);
    const open = hint !== null;
    const visibility = open
        ? 'pointer-events-auto visible opacity-100 motion-safe:transition-opacity motion-safe:duration-180 motion-safe:ease-in-out'
        : 'pointer-events-none invisible opacity-0 motion-safe:transition-[opacity,visibility] motion-safe:duration-[125ms,0ms] motion-safe:delay-[0ms,125ms] motion-safe:ease-out';
    useEffect(() => {
        if (!open) return;
        const dismiss = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setHint(null);
        };
        document.addEventListener('keydown', dismiss);
        return () => document.removeEventListener('keydown', dismiss);
    }, [open]);
    return (
        <span
            className="pointer-events-none ml-auto flex"
            onPointerEnter={(event) => {
                if (event.pointerType === 'mouse') setHint((current) => current ?? 'preview');
            }}
            onPointerLeave={() => setHint((current) => (current === 'preview' ? null : current))}
        >
            <button
                type="button"
                className="pointer-events-auto inline-flex size-4 items-center justify-end rounded-full text-muted transition-colors duration-120 hover:text-ink focus-visible:text-ink active:text-ink pointer-coarse:size-11 motion-reduce:transition-none [&>svg]:pointer-events-none [&>svg]:size-4"
                aria-label={label}
                aria-describedby={id}
                onFocus={(event) => {
                    if (event.currentTarget.matches(':focus-visible')) setHint('preview');
                }}
                onBlur={() => setHint(null)}
                onClick={(event) => {
                    event.currentTarget.focus();
                    setHint((current) => (current === 'pinned' ? null : 'pinned'));
                }}
            >
                <Info />
            </button>
            <span
                id={id}
                className={`absolute right-0 bottom-[calc(50%+0.5rem)] z-10 w-max max-w-[min(32ch,100%)] rounded-control border border-control bg-elevated px-3 py-2 text-[13px] text-ink shadow-panel pointer-coarse:bottom-full ${visibility}`}
                role="tooltip"
                aria-hidden={!open}
            >
                {children}
            </span>
        </span>
    );
}
