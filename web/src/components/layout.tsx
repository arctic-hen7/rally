import { Children, createContext, useContext, type ComponentProps, type ReactNode } from 'react';
import { ChevronRight, Menu, Search } from 'lucide-react';
import { IconButton } from './controls';

// Lets any screen's top bar reach the navigation drawer and search
export const Shell = createContext({ openNavigation() {}, search() {} });

export function TopBar({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
    const shell = useContext(Shell);
    return (
        <header className="top-bar safe-top safe-x flex min-h-[calc(3.25rem+env(safe-area-inset-top))] shrink-0 items-center gap-1 border-b border-line [--gutter:.75rem] workspace:[--gutter:var(--page-gutter)]">
            <IconButton className="workspace:hidden" title="Open navigation" onClick={shell.openNavigation}>
                <Menu />
            </IconButton>
            <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px] text-muted [&_h1]:truncate [&_h1]:text-[15px] [&_h1]:font-semibold [&_h1]:tracking-normal [&_h1]:text-ink">
                {children}
            </div>
            {/* Actions are compact so the bar keeps one quiet height */}
            <div className="flex shrink-0 items-center gap-1 empty:hidden pointer-fine:[&>button]:min-h-7 pointer-fine:[&>button]:px-2.5">
                {actions}
            </div>
            <IconButton className="workspace:hidden" title="Search" onClick={shell.search}>
                <Search />
            </IconButton>
        </header>
    );
}

// A breadcrumb step leading to `title`; renders as a link when it has a destination
export function Crumb({ onClick, children }: { onClick?: () => void; children: ReactNode }) {
    const body = onClick ? (
        <button
            className="truncate rounded-md px-1 py-0.5 hover:bg-hover hover:text-ink pointer-coarse:py-2"
            onClick={onClick}
        >
            {children}
        </button>
    ) : (
        <span className="truncate px-1">{children}</span>
    );
    return (
        <>
            <span className="contents max-[480px]:[&>*]:hidden">{body}</span>
            <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted/60 max-[480px]:hidden" />
        </>
    );
}

// Catalogue and settings screens share the top bar's left edge rather than floating centred
export function Page({ children, narrow = false }: { children: ReactNode; narrow?: boolean }) {
    return (
        <section className="@container/page safe-x safe-bottom min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain pt-6 wrap-anywhere [--gutter:var(--page-gutter)]">
            <div className={narrow ? 'max-w-3xl' : undefined}>{children}</div>
        </section>
    );
}

// A titled, bordered list of records with a compact empty row
export function Collection({
    title,
    action,
    empty,
    children,
}: {
    title?: ReactNode;
    action?: ReactNode;
    empty?: ReactNode;
    children?: ReactNode;
}) {
    return (
        <section className="grid min-w-0 gap-2.5 [&+section]:mt-8">
            {(title || action) && (
                <header className="flex min-h-8 items-center gap-2 text-sm">
                    <h2 className="flex min-w-0 items-center gap-2 text-sm font-semibold">{title}</h2>
                    <span className="ms-auto flex items-center gap-1">{action}</span>
                </header>
            )}
            <div className="divide-y divide-line overflow-clip rounded-panel border border-line">
                {Children.count(children) ? (
                    children
                ) : (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3.5 text-[13px] text-muted">
                        {empty}
                    </div>
                )}
            </div>
        </section>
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

export function FieldError({ children, className = '', ...props }: ComponentProps<'p'>) {
    return (
        <p
            role="alert"
            className={`text-[13px] whitespace-pre-wrap wrap-anywhere text-danger ${className}`}
            {...props}
        >
            {children}
        </p>
    );
}
