import type { ComponentProps, ReactNode } from 'react';

type ButtonTone = 'secondary' | 'primary' | 'quiet' | 'danger';

const control =
    'inline-flex max-w-full shrink-0 select-none touch-manipulation items-center justify-center gap-2 rounded-control font-medium transition-colors duration-150 disabled:pointer-events-none disabled:opacity-45 motion-reduce:transition-none [&>svg]:size-4 [&>svg]:shrink-0';
const tones = {
    secondary:
        'border border-control bg-elevated text-ink hover:border-muted/60 hover:bg-hover active:bg-line',
    primary: 'bg-accent text-on-accent hover:bg-accent/90 active:bg-accent/80',
    quiet: 'text-muted hover:bg-hover hover:text-ink active:bg-line aria-pressed:bg-selection aria-pressed:text-accent',
    danger: 'border border-danger/25 bg-danger/5 text-danger hover:bg-danger/15',
};

export function buttonClasses(tone: ButtonTone = 'secondary') {
    return `${control} min-h-8 px-3 py-1.5 text-[13px] pointer-coarse:min-h-11 ${tones[tone]}`;
}

type ButtonProps = ComponentProps<'button'> & { tone?: ButtonTone };

export function Button({ tone, className = '', type = 'button', ...props }: ButtonProps) {
    return <button type={type} className={`${buttonClasses(tone)} ${className}`} {...props} />;
}

export function IconButton({
    title,
    tone = 'quiet',
    className = '',
    type = 'button',
    ...props
}: ButtonProps & { title: string }) {
    return (
        <button
            type={type}
            title={title}
            aria-label={title}
            className={`${control} size-8 pointer-coarse:size-11 ${tones[tone]} ${className}`}
            {...props}
        />
    );
}

function rowClasses(compact: boolean) {
    const size = compact
        ? 'min-h-7 gap-2 px-2 py-1 text-[13px] [&>svg]:size-3.5'
        : 'min-h-8 gap-2.5 px-2.5 py-1.5 text-[13px] [&>svg]:size-4';
    return `flex w-full min-w-0 items-center rounded-control text-left text-secondary transition-colors hover:bg-hover/70 hover:text-ink active:bg-hover [&[aria-current]]:bg-selection [&[aria-current]]:text-ink aria-expanded:text-ink pointer-coarse:min-h-11 motion-reduce:transition-none [&>svg]:shrink-0 [&>svg]:text-muted [&[aria-current]>svg]:text-accent ${size}`;
}

export function RowButton({
    compact = false,
    className = '',
    ...props
}: ComponentProps<'button'> & { compact?: boolean }) {
    return <button type="button" className={`${rowClasses(compact)} ${className}`} {...props} />;
}

// A row that goes somewhere: a real link, so it can be opened in a new tab
export function RowLink({
    compact = false,
    className = '',
    ...props
}: ComponentProps<'a'> & { href: string; compact?: boolean }) {
    return <a className={`${rowClasses(compact)} ${className}`} {...props} />;
}

const fieldControl =
    'w-full min-w-0 rounded-control border border-control bg-sidebar px-3 py-2 text-sm text-ink placeholder:text-muted/80 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15 disabled:opacity-50 pointer-coarse:min-h-11 pointer-coarse:text-base';

export function Input({ className = '', ...props }: ComponentProps<'input'>) {
    return <input className={`${fieldControl} ${className}`} {...props} />;
}

export function Select({ className = '', ...props }: ComponentProps<'select'>) {
    return <select className={`${fieldControl} ${className}`} {...props} />;
}

export function Textarea({ className = '', ...props }: ComponentProps<'textarea'>) {
    return <textarea className={`${fieldControl} resize-y ${className}`} {...props} />;
}

export function FieldLabel({ className = '', ...props }: ComponentProps<'label'>) {
    return (
        <label
            className={`grid min-w-0 gap-2 text-[13px] font-medium text-secondary ${className}`}
            {...props}
        />
    );
}

export function CheckLabel({ className = '', ...props }: ComponentProps<'label'>) {
    return (
        <label
            className={`flex cursor-pointer items-start gap-2.5 py-1 text-sm text-secondary [&>input]:mt-1 [&>input]:shrink-0 [&>input]:accent-accent ${className}`}
            {...props}
        />
    );
}

export function Actions({ children }: { children: ReactNode }) {
    return <div className="flex flex-wrap items-center gap-2">{children}</div>;
}
