export function Brand() {
    return <img className="size-8 shrink-0 rounded-lg" src="/rally.svg" alt="" />;
}

const marks: Record<string, string> = {
    slate: 'bg-slate-mark',
    violet: 'bg-violet-mark',
    amber: 'bg-amber-mark',
    rose: 'bg-rose-mark',
    teal: 'bg-teal-mark',
    green: 'bg-green-mark',
    blue: 'bg-blue-mark',
};

export function StatusDot({ color }: { color?: string }) {
    return (
        <i
            aria-hidden="true"
            className={`status-dot ${color ?? 'slate'} inline-block size-2 shrink-0 rounded-full ${marks[color ?? 'slate'] ?? marks.slate}`}
        />
    );
}

const avatarColors = [
    'bg-violet-mark/20 text-violet-mark',
    'bg-green-mark/20 text-green-mark',
    'bg-amber-mark/20 text-amber-mark',
    'bg-blue-mark/20 text-blue-mark',
    'bg-rose-mark/20 text-rose-mark',
];

export function Avatar({
    name,
    small = false,
    agent = false,
}: {
    name: string;
    small?: boolean;
    agent?: boolean;
}) {
    const hash = [...name].reduce((sum, char) => sum + char.charCodeAt(0), 0);
    const initials = name
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((word) => word[0]?.toUpperCase())
        .join('');
    return (
        <span
            className={`inline-grid shrink-0 place-items-center rounded-full font-semibold ring-1 ring-inset ring-current/10 ${small ? 'size-6 text-[10px]' : 'size-8 text-xs'} ${agent ? 'bg-selection text-accent' : avatarColors[hash % avatarColors.length]}`}
        >
            {agent ? '✳︎' : initials}
        </span>
    );
}
