import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

// A dropdown anchored to its trigger, closed by Escape or by focus leaving it. It
// floats above the page, so scrolling regions it sits in neither clip nor grow.
export function Menu({
    label,
    trigger,
    above = false,
    className = '',
    children,
}: {
    label: string;
    above?: boolean;
    trigger: (props: { 'aria-expanded': boolean; onClick: () => void }) => ReactNode;
    className?: string;
    children: (close: () => void) => ReactNode;
}) {
    const [open, setOpen] = useState(false);
    const root = useRef<HTMLDivElement>(null),
        popover = useRef<HTMLDivElement>(null);
    const close = () => setOpen(false);
    // Follow the trigger, kept inside the conversation, which may sit beside a pane or on a phone
    useLayoutEffect(() => {
        const anchor = root.current,
            menu = popover.current;
        if (!anchor || !menu) return;
        function place() {
            const at = anchor!.getBoundingClientRect();
            const bounds = (anchor!.closest('.conversation') ?? document.body).getBoundingClientRect();
            const left = Math.max(bounds.left + 8, Math.min(at.left, bounds.right - 8 - menu!.offsetWidth));
            menu!.style.left = left + 'px';
            if (above) menu!.style.bottom = innerHeight - at.top + 8 + 'px';
            else menu!.style.top = at.bottom + 4 + 'px';
        }
        place();
        addEventListener('resize', place);
        addEventListener('scroll', place, true);
        return () => {
            removeEventListener('resize', place);
            removeEventListener('scroll', place, true);
        };
    }, [open, above]);
    return (
        <div
            ref={root}
            className={`relative flex min-w-0 ${className}`}
            onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) close();
            }}
            onKeyDown={(e) => {
                if (e.key === 'Escape') close();
            }}
        >
            {trigger({ 'aria-expanded': open, onClick: () => setOpen(!open) })}
            {open && (
                <div
                    ref={popover}
                    tabIndex={-1}
                    aria-label={label}
                    className={`popover fixed z-20 max-h-[45dvh] w-64 max-w-[calc(100vw-1.5rem)] overflow-y-auto overscroll-contain rounded-panel border border-control bg-elevated p-1 shadow-panel outline-none`}
                >
                    {children(close)}
                </div>
            )}
        </div>
    );
}
