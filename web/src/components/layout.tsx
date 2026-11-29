import type { ComponentProps, ReactNode } from 'react';

export function Page({ children, narrow = false }: { children: ReactNode; narrow?: boolean }) {
    return (
        <section className="@container/page safe-x safe-bottom min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain pt-7 wrap-anywhere [--gutter:clamp(1rem,4%,2.5rem)] workspace:pt-11">
            {narrow ? <div className="mx-auto max-w-3xl">{children}</div> : children}
        </section>
    );
}

export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
    return (
        <header className="mb-7 flex flex-wrap items-center justify-between gap-3">
            <h1>{title}</h1>
            {children}
        </header>
    );
}

export function Section({
    title,
    children,
    action,
}: {
    title: string;
    children: ReactNode;
    action?: ReactNode;
}) {
    return (
        <section className="min-w-0 border-b border-line pb-5 last:border-0 [&+section]:mt-5">
            <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-ink">{title}</h3>
                {action}
            </header>
            <div className="min-w-0 space-y-3 text-[13px] text-secondary">{children}</div>
        </section>
    );
}

export function Panel({ className = '', ...props }: ComponentProps<'aside'>) {
    return (
        <aside
            className={`side-pane safe-top fixed inset-0 z-20 flex min-h-0 min-w-0 flex-col bg-surface pb-[env(safe-area-inset-bottom)] ps-[env(safe-area-inset-left)] pe-[env(safe-area-inset-right)] workspace:static workspace:z-auto workspace:w-[clamp(17rem,25vw,25rem)] workspace:shrink-0 workspace:border-l workspace:border-line ${className}`}
            {...props}
        />
    );
}

export function PanelHeader({ children }: { children: ReactNode }) {
    return (
        <header className="flex min-h-13 shrink-0 items-center gap-2 border-b border-line px-4 text-sm font-medium [&>svg]:size-4 [&>svg]:text-muted [&>button]:ml-auto">
            {children}
        </header>
    );
}

export function PanelBody({ children }: { children: ReactNode }) {
    return (
        <div className="pane-content min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-5 wrap-anywhere">
            {children}
        </div>
    );
}

export function Notice({
    tone = 'info',
    className = '',
    ...props
}: ComponentProps<'div'> & { tone?: 'info' | 'warning' | 'danger' }) {
    const colors = {
        info: 'border-info/20 bg-info/8 text-info',
        warning: 'border-warning/25 bg-warning/8 text-warning',
        danger: 'border-danger/25 bg-danger/8 text-danger',
    };
    return (
        <div
            className={`flex flex-wrap items-center gap-2 rounded-control border px-3 py-2 text-[13px] wrap-anywhere [&>svg]:size-4 [&>svg]:shrink-0 ${colors[tone]} ${className}`}
            {...props}
        />
    );
}

export function EmptyState({
    icon,
    title,
    children,
}: {
    icon: ReactNode;
    title: string;
    children?: ReactNode;
}) {
    return (
        <div className="mx-auto flex min-h-48 max-w-md flex-col items-center justify-center gap-3 px-5 py-10 text-center text-sm text-muted @sm/page:min-h-[clamp(12rem,38cqi,55dvh)]">
            <span
                aria-hidden="true"
                className="mb-1 grid size-11 place-items-center rounded-2xl border border-line bg-surface text-accent [&>svg]:size-5"
            >
                {icon}
            </span>
            <h3 className="text-base font-semibold text-ink">{title}</h3>
            {children}
        </div>
    );
}

export function FieldGroup({ className = '', ...props }: ComponentProps<'div'>) {
    return (
        <div
            className={`trigger-card grid min-w-0 gap-4 rounded-panel border border-line bg-canvas/60 p-4 [&>header]:flex [&>header]:items-center [&>header]:gap-2 [&>header>svg]:size-4 [&>button]:justify-self-start ${className}`}
            {...props}
        />
    );
}

export function SettingRow({ className = '', ...props }: ComponentProps<'div'>) {
    return (
        <div
            className={`setting-line flex flex-wrap items-center gap-2.5 border-b border-line/70 py-2.5 last:border-0 [&>select]:w-auto [&>svg]:size-4 ${className}`}
            {...props}
        />
    );
}

export function FieldError({ children, ...props }: ComponentProps<'p'>) {
    return (
        <p role="alert" className="text-[13px] whitespace-pre-wrap wrap-anywhere text-danger" {...props}>
            {children}
        </p>
    );
}
