const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'narrow' });
const steps: [Intl.RelativeTimeFormatUnit, number][] = [
    ['second', 60],
    ['minute', 60],
    ['hour', 24],
    ['day', 7],
];

// A compact "5m ago" / "Mon 3 Mar" label with the exact moment on hover
export function When({ date, className = '' }: { date: string; className?: string }) {
    const at = new Date(date);
    let amount = (at.getTime() - Date.now()) / 1000;
    let label = '';
    for (const [unit, size] of steps) {
        if (Math.abs(amount) < size) {
            label = unit === 'second' ? 'just now' : relative.format(Math.round(amount), unit);
            break;
        }
        amount /= size;
    }
    label ||= at.toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: at.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    });
    return (
        <time
            className={`shrink-0 text-xs text-muted tabular-nums ${className}`}
            dateTime={date}
            title={at.toLocaleString()}
        >
            {label}
        </time>
    );
}
