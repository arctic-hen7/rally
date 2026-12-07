import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Check, ChevronDown, Plus } from 'lucide-react';
import { Input, RowButton } from './components/controls';

// One entry of the harness catalogue served by `models.list`
export type Model = {
    id: string;
    name: string;
    description: string;
    efforts: { id: string; description: string }[];
    effort: string;
    default: boolean;
};

// Offered for custom models, which the catalogue can't describe
const knownEfforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

export const catalogued = (models: Model[], id: string) => models.find((m) => m.id === id);

export function effortsFor(models: Model[], id: string, current?: string) {
    const listed = catalogued(models, id)?.efforts.map((e) => e.id) ?? knownEfforts;
    return current && !listed.includes(current) ? [...listed, current] : listed;
}

// Keep the chosen effort when the new model supports it, otherwise use the model's default
export function effortAfter(models: Model[], id: string, effort: string) {
    const model = catalogued(models, id);
    return !model || model.efforts.some((e) => e.id === effort) ? effort : model.effort;
}

// A field showing the chosen model that expands in place into the catalogue,
// so long catalogues don't push the effort control out of reach
export function ModelSelect({
    models,
    value,
    choose,
}: {
    models: Model[];
    value: string;
    choose: (id: string) => void;
}) {
    const current = catalogued(models, value);
    const custom = !!value && !current;
    const [open, setOpen] = useState(false),
        [typing, setTyping] = useState(false),
        [draft, setDraft] = useState(custom ? value : '');
    const field = useRef<HTMLButtonElement>(null);
    // Return focus to the field first so a surrounding menu doesn't see focus leave
    function pick(id: string) {
        field.current?.focus();
        setOpen(false);
        setTyping(false);
        choose(id);
    }
    const row = (id: string, name: string, description?: string) => (
        <RowButton
            key={id}
            aria-pressed={id === value}
            title={description}
            className="shrink-0 items-start! py-2 [&>span]:flex [&>span]:min-w-0 [&>span]:flex-col [&>span]:gap-0.5"
            onClick={() => pick(id)}
        >
            <span>
                <span className="truncate text-ink">{name}</span>
                {description && <small className="truncate">{description}</small>}
            </span>
            {id === value && <Check className="ms-auto mt-0.5 text-accent!" />}
        </RowButton>
    );
    return (
        <div className="grid min-w-0 gap-1">
            <button
                ref={field}
                type="button"
                aria-label="Model"
                aria-expanded={open}
                className="flex min-h-10 w-full min-w-0 items-center gap-2 rounded-control border border-control bg-sidebar px-3 py-1.5 text-left hover:border-muted/60 aria-expanded:border-accent pointer-coarse:min-h-11 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted [&>svg]:transition-transform aria-expanded:[&>svg]:rotate-180 motion-reduce:[&>svg]:transition-none"
                onClick={() => setOpen(!open)}
            >
                <span className="grid min-w-0 flex-1">
                    <span className="truncate text-[13px] text-ink">
                        {current?.name ?? (value || 'Choose a model')}
                    </span>
                    {(current?.description || custom) && (
                        <small className="truncate">{current?.description ?? 'Custom model'}</small>
                    )}
                </span>
                <ChevronDown />
            </button>
            {open && (
                <div
                    role="group"
                    aria-label="Models"
                    className="flex max-h-[min(16rem,32dvh)] flex-col gap-px overflow-y-auto overscroll-contain rounded-control border border-line bg-sidebar p-1"
                >
                    {models.map((m) => row(m.id, m.name, m.description))}
                    {custom && row(value, value, 'Custom model')}
                    {typing ? (
                        <div className="p-1">
                            <Input
                                autoFocus
                                aria-label="Custom model"
                                placeholder="Provider model ID, then Enter"
                                className="py-1.5 font-mono text-[13px]"
                                value={draft}
                                onChange={(e) => setDraft(e.target.value)}
                                onKeyDown={(e) => {
                                    // Not a nested form: the agent editor is already one
                                    if (e.key !== 'Enter') return;
                                    e.preventDefault();
                                    if (draft.trim()) pick(draft.trim());
                                }}
                            />
                        </div>
                    ) : (
                        <RowButton className="shrink-0 text-muted" onClick={() => setTyping(true)}>
                            <Plus />
                            Custom model…
                        </RowButton>
                    )}
                    {!models.length && (
                        <small className="px-2.5 py-1">The harness hasn’t listed any models.</small>
                    )}
                </div>
            )}
        </div>
    );
}

// An ordered scale, so a slider that names only the selected level
export function EffortChoice({
    options,
    value,
    choose,
    describe,
}: {
    options: string[];
    value: string;
    choose: (effort: string) => void;
    describe?: (effort: string) => string | undefined;
}) {
    const [draft, setDraft] = useState<string>();
    const input = useRef<HTMLInputElement>(null);
    const shown = draft ?? value;
    const index = Math.max(0, options.indexOf(shown));
    const commit = useRef(choose);
    commit.current = choose;
    // The native change event fires when a drag is released or a key is pressed
    useEffect(() => {
        const slider = input.current!;
        const release = () => {
            const effort = options[slider.valueAsNumber];
            setDraft(undefined);
            if (effort) commit.current(effort);
        };
        slider.addEventListener('change', release);
        return () => slider.removeEventListener('change', release);
    }, [options.join()]);
    const last = Math.max(1, options.length - 1);
    const description = describe?.(shown);
    return (
        <div className="grid gap-2">
            <div className="flex items-baseline justify-between gap-3 text-[13px]">
                <span className="font-medium text-secondary">Reasoning effort</span>
                <span className="font-medium text-ink capitalize">{shown}</span>
            </div>
            <input
                ref={input}
                type="range"
                aria-label="Reasoning effort"
                aria-valuetext={shown}
                min={0}
                max={options.length - 1}
                step={1}
                value={index}
                onChange={(e) => setDraft(options[e.target.valueAsNumber])}
                style={{ '--fill': `${(index / last) * 100}%` } as CSSProperties}
                className="effort-slider h-5 w-full cursor-pointer appearance-none bg-transparent pointer-coarse:h-9"
            />
            <div aria-hidden="true" className="-mt-1.5 flex justify-between px-1.5">
                {options.map((effort, i) => (
                    <i
                        key={effort}
                        className={`size-1 rounded-full ${i <= index ? 'bg-accent/70' : 'bg-control'}`}
                    />
                ))}
            </div>
            {description && description.toLowerCase() !== shown.toLowerCase() && <small>{description}</small>}
        </div>
    );
}

// The model and effort fields of the agent editor
export function ModelFields({
    models,
    model,
    effort,
    change,
}: {
    models: Model[];
    model: string;
    effort: string;
    change: (model: string, effort: string) => void;
}) {
    const label = 'text-[13px] font-medium text-secondary';
    return (
        <>
            <div className="grid gap-2">
                <span className={label}>Model</span>
                <ModelSelect
                    models={models}
                    value={model}
                    choose={(id) => change(id, effortAfter(models, id, effort))}
                />
            </div>
            <div className="rounded-control border border-control bg-sidebar px-3 py-2.5">
                <EffortChoice
                    options={effortsFor(models, model, effort)}
                    value={effort}
                    describe={(e) => catalogued(models, model)?.efforts.find((x) => x.id === e)?.description}
                    choose={(next) => change(model, next)}
                />
            </div>
        </>
    );
}
