import { useRef, useEffect, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { IconButton } from './controls';

export function Modal({
    title,
    onClose,
    onDialog,
    children,
    wide = false,
}: {
    title: string;
    onClose: () => void;
    onDialog?: (node: HTMLDialogElement | null) => void;
    children: ReactNode;
    wide?: boolean;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        ref.current?.showModal();
        onDialog?.(ref.current);
        return () => onDialog?.(null);
    }, [onDialog]);
    return (
        <dialog
            ref={ref}
            aria-label={title}
            className={`m-auto max-h-[85dvh] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-2xl border border-control bg-surface p-0 text-ink shadow-panel backdrop:bg-black/55 backdrop:backdrop-blur-sm ${wide ? 'w-xl' : 'w-md'}`}
            onCancel={onClose}
            onClick={(e) => {
                if (e.target === ref.current) {
                    const r = ref.current!.getBoundingClientRect();
                    if (
                        e.clientX < r.left ||
                        e.clientX > r.right ||
                        e.clientY < r.top ||
                        e.clientY > r.bottom
                    )
                        onClose();
                }
            }}
        >
            <div className="flex items-center justify-between border-b border-line px-5 py-3">
                <h2>{title}</h2>
                <IconButton title="Close" onClick={onClose}>
                    <X />
                </IconButton>
            </div>
            {children}
        </dialog>
    );
}
