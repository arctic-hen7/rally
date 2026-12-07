import { useEffect, useState } from 'react';
import { Plus, SlidersHorizontal } from 'lucide-react';
import { Menu } from './components/menu';
import { catalogued, effortAfter, effortsFor, EffortChoice, ModelSelect, type Model } from './models';
import { Modal } from './components/dialog';
import { api } from './api';
import { Actions, Button, CheckLabel, FieldLabel, IconButton, Select } from './components/controls';
import { FieldError, Notice, Section } from './components/layout';

type Agent = { id: string; name: string; model: string; effort: string };
export type ModelChoice = { model: string; effort: string };
type Resource = { id: string; title: string; kind?: string };

// Chooses the model and effort an agent uses for future turns in this conversation.
// Agents not yet here are `held`: their choice travels with the message that brings them in.
export function ModelPicker({
    thread,
    agents,
    mentioned,
    models,
    held = [],
    hold,
    changed,
}: {
    thread: string;
    agents: Agent[];
    mentioned: string[];
    models: Model[];
    held?: string[];
    hold?: (agent: string, choice: ModelChoice) => void;
    changed: () => void;
}) {
    const matched = agents.filter((a) => mentioned.includes(a.id));
    const [picked, setPicked] = useState(''),
        [chosen, setChosen] = useState<Agent>(),
        [error, setError] = useState('');
    const listed =
        agents.find((a) => a.id === picked) ?? (matched.length === 1 ? matched[0] : undefined) ?? agents[0];
    if (!listed) return null;
    // Show a choice immediately rather than waiting for the conversation to refresh
    const agent = chosen?.id === listed.id ? chosen : listed;
    const joining = held.includes(agent.id);
    async function save(model: string, effort: string) {
        setChosen({ ...agent, model, effort });
        if (joining) return hold?.(agent.id, { model, effort });
        try {
            await api('thread.model', { thread, agent: agent.id, model, effort });
            setError('');
            changed();
        } catch (e: any) {
            setError(e.message);
        }
    }
    const current = catalogued(models, agent.model);
    return (
        <Menu
            label="Model picker"
            above
            className="[&>.popover]:max-h-[80dvh] [&>.popover]:w-80"
            trigger={(props) => (
                <Button tone="quiet" title="Model picker" aria-label="Model picker" {...props}>
                    <SlidersHorizontal />
                    <span className="max-w-40 truncate">{current?.name ?? agent.model}</span>
                    <span className="text-muted/70 max-sm:hidden">{agent.effort}</span>
                </Button>
            )}
        >
            {() => (
                <div className="grid gap-3 p-1.5">
                    {agents.length > 1 && (
                        <div role="group" aria-label="Agent" className="flex flex-wrap gap-1">
                            {agents.map((a) => (
                                <Button
                                    key={a.id}
                                    tone="quiet"
                                    className="min-h-7! px-2!"
                                    aria-pressed={a.id === agent.id}
                                    onClick={() => setPicked(a.id)}
                                >
                                    {a.name}
                                </Button>
                            ))}
                        </div>
                    )}
                    {joining && (
                        <small className="px-1.5">
                            {agent.name} joins with this model when you send your message.
                        </small>
                    )}
                    <ModelSelect
                        key={agent.id}
                        models={models}
                        value={agent.model}
                        choose={(model) => save(model, effortAfter(models, model, agent.effort))}
                    />
                    <div className="border-t border-line px-1.5 pt-3 pb-1">
                        <EffortChoice
                            options={effortsFor(models, agent.model, agent.effort)}
                            value={agent.effort}
                            describe={(e) => current?.efforts.find((x) => x.id === e)?.description}
                            choose={(effort) => save(agent.model, effort)}
                        />
                    </div>
                    {error && <FieldError>{error}</FieldError>}
                </div>
            )}
        </Menu>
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
