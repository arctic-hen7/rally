import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

// A dropdown anchored to its trigger, closed by Escape or by focus leaving it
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
    const popover = useRef<HTMLDivElement>(null);
    const close = () => setOpen(false);
    // Keep the menu inside the conversation, which may sit beside a pane or on a phone
    useLayoutEffect(() => {
        const menu = popover.current;
        if (!menu) return;
        const bounds = (menu.closest('.conversation') ?? document.body).getBoundingClientRect();
        const rect = menu.getBoundingClientRect();
        const shift = Math.min(0, bounds.right - 8 - rect.right) || Math.max(0, bounds.left + 8 - rect.left);
        menu.style.translate = `${shift}px 0`;
    }, [open]);
    return (
        <div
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
                    className={`popover absolute z-20 ${above ? 'bottom-full mb-2' : 'top-full mt-1'} max-h-[45dvh] w-64 max-w-[calc(100vw-1.5rem)] overflow-y-auto overscroll-contain rounded-panel border border-control bg-elevated p-1 shadow-panel outline-none`}
                >
                    {children(close)}
                </div>
            )}
        </div>
    );
}
