import { useEffect, useId, useState } from 'react';
import { ArrowLeft, ChevronRight, Plus, SlidersHorizontal, X } from 'lucide-react';
import { Modal } from './components/dialog';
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
type Resource = { id: string; title: string; kind?: string };

export function ModelPicker({
    thread,
    agents,
    mentioned,
    available,
    changed,
}: {
    thread: string;
    agents: Agent[];
    mentioned: string[];
    available: string[];
    changed: () => void;
}) {
    const [step, setStep] = useState(''),
        [agent, setAgent] = useState<Agent>(),
        [model, setModel] = useState(''),
        [error, setError] = useState('');
    const choices = useId();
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
        <div className="min-w-0 @min-[600px]/chat:relative">
            <Button
                tone="quiet"
                title="Model picker"
                aria-label="Model picker"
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
                                list={choices}
                                required
                                autoFocus
                                value={model}
                                onChange={(e) => setModel(e.target.value)}
                            />
                            <datalist id={choices}>
                                {Array.from(new Set([...available, ...agents.map((a) => a.model)])).map(
                                    (name) => (
                                        <option value={name} key={name} />
                                    ),
                                )}
                            </datalist>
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
    const [open, setOpen] = useState(false);
    const role = request.role || request.actions.join(', ');
    return (
        <>
            <Notice>
                <strong>
                    {request.agent} requests {role} access
                </strong>
                <Button onClick={() => setOpen(true)}>Review request</Button>
            </Notice>
            {open && (
                <Modal title="Agent access request" onClose={() => setOpen(false)}>
                    <div className="space-y-3 p-4">
                        <p>
                            <strong>{request.agent}</strong> requests {role} access to{' '}
                            {request.target === '*' ? 'all resources you can access' : request.target}.
                        </p>
                        <p className="whitespace-pre-wrap border-s-2 border-control ps-3">{request.reason}</p>
                        <Actions>
                            <Button onClick={() => decide('turn')}>Allow this turn</Button>
                            <Button onClick={() => decide('thread')}>Allow this {label}</Button>
                            <Button onClick={() => decide('deny')}>Deny</Button>
                        </Actions>
                    </div>
                </Modal>
            )}
        </>
    );
}

export function AgentAccess({
    origin,
    mission,
    threads,
    missions,
    agents,
    skills,
    label,
}: {
    origin: string;
    mission: string;
    threads: Resource[];
    missions: Resource[];
    agents: { id: string; name: string }[];
    skills: { id: string; name: string }[];
    label: string;
}) {
    const [roles, setRoles] = useState<any[]>([]),
        [grants, setGrants] = useState<any[]>([]);
    const [role, setRole] = useState('reader'),
        [target, setTarget] = useState(origin),
        [conversation, setConversation] = useState(''),
        [otherThreads, setOtherThreads] = useState<Resource[]>([]),
        [delegable, setDelegable] = useState(false),
        [adding, setAdding] = useState(false);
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
    const selectedMission = missions.find((m) => m.id === target);
    const conversations = target === mission ? threads : otherThreads;
    const noun = selectedMission?.kind === 'mission' ? 'thread' : 'chat';
    useEffect(() => {
        if (!selectedMission || target === mission) return;
        let current = true;
        api('thread.list', { mission: target })
            .then((rows) => {
                if (current) setOtherThreads(rows.filter((t: Resource) => t.kind !== 'working'));
            })
            .catch((e) => {
                if (current) setError(e.message);
            });
        return () => {
            current = false;
        };
    }, [target, mission, selectedMission?.id]);
    async function update(op: string, data: object) {
        try {
            await api('access.' + op, { origin, ...data });
            setRevision((r) => r + 1);
            setError('');
            setAdding(false);
        } catch (e: any) {
            setError(e.message);
        }
    }
    return (
        <Section
            title={'Agent access for this ' + label}
            action={
                !adding && (
                    <IconButton title="Grant access" onClick={() => setAdding(true)}>
                        <Plus />
                    </IconButton>
                )
            }
        >
            {!grants.length && !adding && (
                <p className="text-muted">No additional access granted to agents here.</p>
            )}
            {grants.map((g) => (
                <div className="flex flex-wrap items-center justify-between gap-2" key={g.id}>
                    <span>
                        <b className="font-medium text-ink">
                            {roles.find((r) => r.id === g.role)?.name || g.actions.join(', ')}
                        </b>{' '}
                        · {g.target === '*' ? 'All resources I can access' : g.target}
                    </span>
                    <Button tone="quiet" onClick={() => update('revoke', { grant: g.id })}>
                        Remove
                    </Button>
                </div>
            ))}
            {adding && (
                <form
                    className="grid gap-3 rounded-panel border border-line bg-canvas/60 p-3"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void update('grant', { target: conversation || target, role, delegable });
                    }}
                >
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
                        <Select
                            value={target}
                            onChange={(e) => {
                                setTarget(e.target.value);
                                setConversation('');
                                setOtherThreads([]);
                            }}
                        >
                            <option value={origin}>This {label}</option>
                            <option value="*">All resources I can access</option>
                            <optgroup label="Missions, workspaces and bots">
                                {missions
                                    .filter((r) => r.id !== origin)
                                    .map((r) => (
                                        <option key={r.id} value={r.id}>
                                            {r.title} · {r.id}
                                        </option>
                                    ))}
                            </optgroup>
                            {[
                                { label: 'Agents', items: agents },
                                { label: 'Skills', items: skills },
                            ].map(({ label, items }) => (
                                <optgroup key={label} label={label}>
                                    {items.map((r) => (
                                        <option key={r.id} value={r.id}>
                                            {r.name}
                                        </option>
                                    ))}
                                </optgroup>
                            ))}
                        </Select>
                    </FieldLabel>
                    {selectedMission && (
                        <FieldLabel>
                            {noun === 'thread' ? 'Thread' : 'Chat'}
                            <Select value={conversation} onChange={(e) => setConversation(e.target.value)}>
                                <option value="">All {noun}s</option>
                                {conversations.map((t) => (
                                    <option key={t.id} value={t.id}>
                                        {t.title}
                                    </option>
                                ))}
                            </Select>
                        </FieldLabel>
                    )}
                    <CheckLabel>
                        <input
                            type="checkbox"
                            checked={delegable}
                            onChange={(e) => setDelegable(e.target.checked)}
                        />
                        Allow routines to use this access
                    </CheckLabel>
                    <Actions>
                        <Button type="submit" tone="primary">
                            Add access
                        </Button>
                        <Button onClick={() => setAdding(false)}>Cancel</Button>
                    </Actions>
                </form>
            )}
            {error && <FieldError>{error}</FieldError>}
        </Section>
    );
}
