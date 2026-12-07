import { useState } from 'react';
import { Check, Plus } from 'lucide-react';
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

export function ModelList({
    models,
    value,
    choose,
}: {
    models: Model[];
    value: string;
    choose: (id: string) => void;
}) {
    const custom = !!value && !catalogued(models, value);
    const [typing, setTyping] = useState(false),
        [draft, setDraft] = useState(custom ? value : '');
    const row = (id: string, name: string, description?: string) => (
        <RowButton
            key={id}
            aria-pressed={id === value}
            className="items-start! py-2 [&>span]:grid [&>span]:min-w-0 [&>span]:gap-0.5"
            onClick={() => choose(id)}
        >
            <span>
                <span className="truncate text-ink">{name}</span>
                {description && <small className="line-clamp-2">{description}</small>}
            </span>
            {id === value && <Check className="ms-auto mt-0.5 text-accent!" />}
        </RowButton>
    );
    return (
        <div role="group" aria-label="Model" className="grid gap-px">
            {models.map((m) => row(m.id, m.name, m.description))}
            {custom && row(value, value, 'Custom model')}
            {typing ? (
                <form
                    className="flex gap-1.5 p-1"
                    onSubmit={(e) => {
                        e.preventDefault();
                        if (draft.trim()) choose(draft.trim());
                    }}
                >
                    <Input
                        autoFocus
                        required
                        aria-label="Custom model"
                        placeholder="Provider model ID"
                        className="py-1.5 font-mono text-[13px]"
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                    />
                </form>
            ) : (
                <RowButton className="text-muted" onClick={() => setTyping(true)}>
                    <Plus />
                    Custom model…
                </RowButton>
            )}
            {!models.length && <small className="px-2.5 py-1">The harness hasn’t listed any models.</small>}
        </div>
    );
}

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
    return (
        <div
            role="radiogroup"
            aria-label="Reasoning effort"
            className="grid auto-cols-fr grid-flow-col gap-1 rounded-control bg-sidebar p-1"
        >
            {options.map((effort) => (
                <button
                    key={effort}
                    type="button"
                    role="radio"
                    aria-checked={effort === value}
                    title={describe?.(effort)}
                    className="min-h-7 rounded-md px-1 text-xs text-muted hover:text-ink aria-checked:bg-elevated aria-checked:font-medium aria-checked:text-ink aria-checked:shadow-sm pointer-coarse:min-h-10"
                    onClick={() => choose(effort)}
                >
                    {effort}
                </button>
            ))}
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
                <div className="max-h-80 overflow-y-auto rounded-control border border-control bg-sidebar p-1">
                    <ModelList
                        models={models}
                        value={model}
                        choose={(id) => change(id, effortAfter(models, id, effort))}
                    />
                </div>
            </div>
            <div className="grid gap-2">
                <span className={label}>Reasoning effort</span>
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
