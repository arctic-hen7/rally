import { useEffect, useState } from 'react';
import { ArrowLeft, ChevronRight, SlidersHorizontal, X } from 'lucide-react';
import { api } from './api';
import {
    Actions,
    Button,
    CheckLabel,
    FieldLabel,
    IconButton,
    Input,
    RowButton,
    Select,
} from './components/controls';
import { FieldError, Notice, Section } from './components/layout';

type Agent = { id: string; name: string; model: string; effort: string };
type Resource = { id: string; title: string };

export function ModelPicker({
    thread,
    agents,
    mentioned,
    changed,
}: {
    thread: string;
    agents: Agent[];
    mentioned: string[];
    changed: () => void;
}) {
    const [step, setStep] = useState(''),
        [agent, setAgent] = useState<Agent>(),
        [model, setModel] = useState(''),
        [error, setError] = useState('');
    const matched = agents.filter((a) => mentioned.includes(a.id));
    const initial = matched.length === 1 ? matched[0] : agents.length === 1 ? agents[0] : undefined;
    function choose(a: Agent) {
        setAgent(a);
        setModel(a.model);
        setStep('Model');
    }
    async function save(effort: string) {
        try {
            await api('thread.model', { thread, agent: agent!.id, model, effort });
            setStep('');
            changed();
        } catch (e: any) {
            setError(e.message);
        }
    }
    if (!agents.length) return null;
    return (
        <div className="relative min-w-0">
            <Button
                tone="quiet"
                title="Model picker"
                aria-expanded={!!step}
                onClick={() => {
                    setError('');
                    if (step) setStep('');
                    else if (initial) choose(initial);
                    else setStep('Agent');
                }}
            >
                <SlidersHorizontal />
                <span className="max-w-32 truncate">{initial?.model || 'Model'}</span>
            </Button>
            {step && (
                <div
                    className="absolute bottom-full left-0 z-20 mb-2 max-h-[45dvh] w-56 max-w-[64vw] overflow-auto rounded-panel border border-control bg-elevated p-2 shadow-panel"
                    onKeyDown={(e) => {
                        if (e.key === 'Escape') setStep('');
                    }}
                >
                    <div className="flex items-center gap-1 text-xs font-semibold">
                        {(step === 'Effort' || (step === 'Model' && !initial)) && (
                            <IconButton
                                title="Back"
                                onClick={() => setStep(step === 'Effort' ? 'Model' : 'Agent')}
                            >
                                <ArrowLeft />
                            </IconButton>
                        )}
                        {step}
                        <IconButton
                            className="ms-auto"
                            title="Close model picker"
                            onClick={() => setStep('')}
                        >
                            <X />
                        </IconButton>
                    </div>
                    {step === 'Agent' &&
                        agents.map((a) => (
                            <RowButton key={a.id} onClick={() => choose(a)}>
                                {a.name}
                                <ChevronRight />
                            </RowButton>
                        ))}
                    {step === 'Model' && (
                        <form
                            onSubmit={(e) => {
                                e.preventDefault();
                                setStep('Effort');
                            }}
                        >
                            <Input
                                aria-label="Model"
                                required
                                autoFocus
                                value={model}
                                onChange={(e) => setModel(e.target.value)}
                            />
                            <Button type="submit" disabled={!model.trim()}>
                                Reasoning effort <ChevronRight />
                            </Button>
                        </form>
                    )}
                    {step === 'Effort' &&
                        Array.from(
                            new Set([
                                'none',
                                'minimal',
                                'low',
                                'medium',
                                'high',
                                'xhigh',
                                'max',
                                'ultra',
                                agent!.effort,
                            ]),
                        ).map((effort) => (
                            <RowButton
                                key={effort}
                                aria-pressed={agent!.effort === effort}
                                onClick={() => save(effort)}
                            >
                                {effort}
                            </RowButton>
                        ))}
                    {error && <FieldError>{error}</FieldError>}
                </div>
            )}
        </div>
    );
}

export function AccessRequest({
    request,
    label,
    decide,
}: {
    request: any;
    label: string;
    decide: (decision: string) => void;
}) {
    return (
        <Notice>
            <div className="basis-full">
                <strong>
                    {request.agent} requests {request.role || request.actions.join(', ')} access
                </strong>
                <div>{request.target === '*' ? 'All resources you can access' : request.target}</div>
                <p className="mt-1 whitespace-pre-wrap text-ink">{request.reason}</p>
            </div>
            <Button onClick={() => decide('turn')}>Allow this turn</Button>
            <Button onClick={() => decide('thread')}>Allow this {label}</Button>
            <Button onClick={() => decide('deny')}>Deny</Button>
        </Notice>
    );
}

export function AgentAccess({
    origin,
    mission,
    threads,
    missions,
    label,
}: {
    origin: string;
    mission: string;
    threads: Resource[];
    missions: Resource[];
    label: string;
}) {
    const [roles, setRoles] = useState<any[]>([]),
        [grants, setGrants] = useState<any[]>([]);
    const [role, setRole] = useState('reader'),
        [target, setTarget] = useState(origin),
        [delegable, setDelegable] = useState(false);
    const [error, setError] = useState(''),
        [revision, setRevision] = useState(0);
    useEffect(() => {
        let live = true;
        Promise.all([api('access.roles'), api('access.grants', { origin })])
            .then(([catalog, rows]) => {
                if (live) {
                    setRoles(catalog.roles);
                    setGrants(rows);
                }
            })
            .catch((e) => {
                if (live) setError(e.message);
            });
        return () => {
            live = false;
        };
    }, [origin, revision]);
    async function update(op: string, data: object) {
        try {
            await api('access.' + op, { origin, ...data });
            setRevision((r) => r + 1);
            setError('');
        } catch (e: any) {
            setError(e.message);
        }
    }
    return (
        <Section title={'Agent access for this ' + label}>
            {grants.map((g) => (
                <div className="flex flex-wrap items-center justify-between gap-2" key={g.id}>
                    <span>
                        {g.role || g.actions.join(', ')} · {g.target}
                    </span>
                    <Button onClick={() => update('revoke', { grant: g.id })}>Remove</Button>
                </div>
            ))}
            <FieldLabel>
                Role
                <Select value={role} onChange={(e) => setRole(e.target.value)}>
                    {roles.map((r) => (
                        <option key={r.id} value={r.id}>
                            {r.name}
                        </option>
                    ))}
                </Select>
            </FieldLabel>
            <FieldLabel>
                Access to
                <Select value={target} onChange={(e) => setTarget(e.target.value)}>
                    <option value={origin}>This {label}</option>
                    {origin !== mission && (
                        <option value={mission}>
                            Entire {missions.find((m) => m.id === mission)?.title}
                        </option>
                    )}
                    <option value="*">All resources I can access</option>
                    {missions
                        .filter((r) => r.id !== mission)
                        .map((r) => (
                            <option key={r.id} value={r.id}>
                                {r.title}
                            </option>
                        ))}
                    {threads
                        .filter((r) => r.id !== origin)
                        .map((r) => (
                            <option key={r.id} value={r.id}>
                                {r.title}
                            </option>
                        ))}
                </Select>
            </FieldLabel>
            <CheckLabel>
                <input type="checkbox" checked={delegable} onChange={(e) => setDelegable(e.target.checked)} />
                Allow routines to use this access
            </CheckLabel>
            <Actions>
                <Button onClick={() => update('grant', { target, role, delegable })}>Add access</Button>
            </Actions>
            {error && <FieldError>{error}</FieldError>}
        </Section>
    );
}
