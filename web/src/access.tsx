import { useState, useEffect, type ReactNode } from 'react';
import { Eye, EyeOff, KeyRound, LockKeyhole, Plus, X } from 'lucide-react';
import { api } from './api';
import {
    IconButton,
    Actions,
    Button,
    Input,
    Select,
    Textarea,
    CheckLabel,
    FieldLabel,
} from './components/controls';
import { FieldError, Section, SettingRow, Notice } from './components/layout';

export function ModelSettings() {
    const [model, setModel] = useState(''),
        [budget, setBudget] = useState(12),
        [provider, setProvider] = useState<any>(null),
        [message, setMessage] = useState('');
    useEffect(() => {
        api('models.settings')
            .then((r) => {
                setModel(r.model);
                setBudget(r.loop_budget);
                setProvider(r.provider);
            })
            .catch((e) => setMessage(e.message));
    }, []);
    return (
        <Section title="Models">
            <form
                className="grid min-w-0 max-w-xl gap-3 [&>button]:justify-self-start"
                onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                        await api('models.settings', { model, loop_budget: budget });
                        setMessage('Saved.');
                    } catch (err: any) {
                        setMessage(err.message);
                    }
                }}
            >
                <FieldLabel>
                    Small model
                    <Input required value={model} onChange={(e) => setModel(e.target.value)} />
                </FieldLabel>
                <FieldLabel>
                    Loop budget
                    <Input
                        type="number"
                        min={1}
                        required
                        value={budget}
                        onChange={(e) => setBudget(e.target.valueAsNumber)}
                    />
                </FieldLabel>
                <Button type="submit">Save settings</Button>
                {provider?.error && <FieldError>{provider.error}</FieldError>}
                {message && <small role="status">{message}</small>}
            </form>
        </Section>
    );
}

export function SecretsPanel({ target, onAdded }: { target: string; onAdded?: () => void }) {
    const [open, setOpen] = useState(false),
        [entries, setEntries] = useState<Record<string, any>>({}),
        [error, setError] = useState(''),
        [editing, setEditing] = useState<string | null>(null),
        [name, setName] = useState(''),
        [value, setValue] = useState(''),
        [revealed, reveal] = useState(false),
        [busy, setBusy] = useState(false);
    useEffect(() => {
        let live = true;
        if (open)
            api('secrets.list', { target })
                .then((v) => {
                    if (live) setEntries(v);
                })
                .catch((e) => {
                    if (live) setError(e.message);
                });
        return () => {
            live = false;
        };
    }, [target, open]);
    function begin(key: string) {
        setEditing(key);
        setName(key);
        setValue(entries[key]?.value ?? '');
        reveal(false);
        setError('');
    }
    async function apply(key: string, value: string | null) {
        setBusy(true);
        setError('');
        try {
            const old = entries[key];
            const result = await api('secrets.apply', {
                target,
                changes: { [key]: { value, base: old?.checksum ?? null, source: old?.source ?? null } },
            });
            setEntries(result);
            setEditing(null);
            setValue('');
            if (!old && value !== null) onAdded?.();
        } catch (e: any) {
            setError(e.message);
        } finally {
            setBusy(false);
        }
    }
    return (
        <Section
            title="Secrets"
            action={
                <Button
                    aria-expanded={open}
                    onClick={() => {
                        setOpen(!open);
                        setEntries({});
                        setEditing(null);
                        setValue('');
                        setError('');
                    }}
                >
                    <KeyRound />
                    {open ? 'Close' : 'Manage secrets'}
                </Button>
            }
        >
            {open && (
                <>
                    {Object.entries(entries).map(([key, s]) => (
                        <SettingRow key={key} className="secret-row justify-between">
                            <div>
                                <code>{key}</code>
                                <small>
                                    {s.conflict
                                        ? 'Conflicting skills — set an override'
                                        : s.sources?.length > 1
                                          ? 'Overrides ' +
                                            s.sources
                                                .slice(0, -1)
                                                .map((x: any) => x.name)
                                                .join(', ')
                                          : s.source !== target
                                            ? 'From ' + s.sources?.[0]?.name
                                            : '••••••••'}
                                </small>
                            </div>
                            <Button onClick={() => begin(key)}>
                                {s.source === target ? 'Edit' : 'Override'}
                            </Button>
                        </SettingRow>
                    ))}
                    {editing === null ? (
                        <Button onClick={() => begin('')}>
                            <Plus />
                            Add secret
                        </Button>
                    ) : (
                        <form
                            className="grid min-w-0 max-w-xl gap-3 [&>button]:justify-self-start"
                            onSubmit={(e) => {
                                e.preventDefault();
                                void apply(name, value);
                            }}
                        >
                            <FieldLabel>
                                Environment variable
                                <Input
                                    required
                                    readOnly={!!editing}
                                    pattern="[a-zA-Z_][a-zA-Z_0-9]*"
                                    value={name}
                                    onChange={(e) => setName(e.target.value)}
                                />
                            </FieldLabel>
                            <FieldLabel>
                                Secret value
                                {revealed ? (
                                    <Textarea value={value} onChange={(e) => setValue(e.target.value)} />
                                ) : (
                                    <Input
                                        type="password"
                                        autoComplete="new-password"
                                        value={value}
                                        onChange={(e) => setValue(e.target.value)}
                                    />
                                )}
                            </FieldLabel>
                            <Actions>
                                <Button type="button" onClick={() => reveal(!revealed)}>
                                    {revealed ? <EyeOff /> : <Eye />}
                                    {revealed ? 'Hide' : 'Reveal'}
                                </Button>
                                <Button
                                    type="submit"
                                    tone="primary"
                                    disabled={busy || (!editing && !!entries[name])}
                                >
                                    Save secret
                                </Button>
                                <Button
                                    type="button"
                                    onClick={() => {
                                        setEditing(null);
                                        setValue('');
                                    }}
                                >
                                    Cancel
                                </Button>
                                {editing && entries[editing]?.source === target && (
                                    <Button type="button" onClick={() => apply(editing, null)}>
                                        Delete secret
                                    </Button>
                                )}
                            </Actions>
                        </form>
                    )}
                    {error && <FieldError>{error}</FieldError>}
                </>
            )}
        </Section>
    );
}

export function ResourceAccess({
    resource,
    kind,
    data,
    refresh,
    children,
}: {
    resource: any;
    kind: 'skill' | 'agent';
    data: any;
    refresh: () => void;
    children?: ReactNode;
}) {
    const [access, setAccess] = useState<any>(null),
        [principal, setPrincipal] = useState(''),
        [error, setError] = useState(''),
        [suggest, setSuggest] = useState(false),
        [widen, confirmWiden] = useState(false);
    const target = resource.id;
    useEffect(() => {
        let live = true;
        api('resource.privacy', { target })
            .then((v) => {
                if (live) setAccess(v);
            })
            .catch((e) => {
                if (live) setError(e.message);
            });
        return () => {
            live = false;
        };
    }, [target, resource]);
    async function save(fields: any) {
        try {
            setAccess(await api('resource.privacy', { target, ...fields }));
            setSuggest(false);
            confirmWiden(false);
            setError('');
            refresh();
        } catch (e: any) {
            setError(e.message);
        }
    }
    const people = [...data.people, ...data.groups];
    return (
        <>
            <Section title="Access">
                {access && (
                    <>
                        <CheckLabel>
                            <input
                                type="checkbox"
                                checked={access.private}
                                onChange={(e) => {
                                    if (!e.target.checked && kind === 'agent') confirmWiden(true);
                                    else void save({ private: e.target.checked });
                                }}
                            />
                            Make this {kind} private
                        </CheckLabel>
                        {widen && (
                            <Notice>
                                <span>
                                    Everyone in the organisation will be able to use this agent, its attached
                                    private skills, and any secrets the agent has.
                                </span>
                                <Button onClick={() => save({ private: false, confirm: true })}>
                                    Make organisation-wide
                                </Button>
                                <Button onClick={() => confirmWiden(false)}>Cancel</Button>
                            </Notice>
                        )}
                        {access.private && (
                            <>
                                <small>Invite people or groups to use this {kind} in new missions.</small>
                                {access.invites.map((id: string) => (
                                    <SettingRow key={id}>
                                        {people.find((p: any) => p.id === id)?.name ?? id}
                                        <IconButton
                                            title="Remove invitation"
                                            onClick={() =>
                                                save({
                                                    invites: access.invites.filter((s: string) => s !== id),
                                                })
                                            }
                                        >
                                            <X />
                                        </IconButton>
                                    </SettingRow>
                                ))}
                                <Actions>
                                    <Select
                                        aria-label="Invite person or group"
                                        value={principal}
                                        onChange={(e) => setPrincipal(e.target.value)}
                                    >
                                        <option value="">Choose person or group</option>
                                        {people
                                            .filter((p: any) => !access.invites.includes(p.id))
                                            .map((p: any) => (
                                                <option value={p.id} key={p.id}>
                                                    {p.name}
                                                </option>
                                            ))}
                                    </Select>
                                    <Button
                                        disabled={!principal}
                                        onClick={() => {
                                            void save({ invites: [...access.invites, principal] });
                                            setPrincipal('');
                                        }}
                                    >
                                        Invite
                                    </Button>
                                </Actions>
                            </>
                        )}
                        <h4>{kind === 'skill' ? 'Attached to' : 'Invited to'}</h4>
                        {access.targets.length ? (
                            access.targets.map((t: any) => (
                                <SettingRow key={t.id}>
                                    <span>{t.name}</span>
                                    <small>{t.id}</small>
                                    {kind === 'skill' && (
                                        <Button
                                            onClick={async () => {
                                                try {
                                                    await api('skill.detach', {
                                                        skill: target,
                                                        target: t.id,
                                                    });
                                                    refresh();
                                                } catch (e: any) {
                                                    setError(e.message);
                                                }
                                            }}
                                        >
                                            Detach
                                        </Button>
                                    )}
                                </SettingRow>
                            ))
                        ) : (
                            <small>No attachments yet</small>
                        )}
                    </>
                )}
                {error && <FieldError>{error}</FieldError>}
            </Section>
            {children}
            <SecretsPanel
                key={target}
                target={target}
                onAdded={() => {
                    if (!access?.private) setSuggest(true);
                }}
            />
            {suggest && (
                <Notice role="status">
                    <LockKeyhole />
                    <span>This {kind} contains secrets and is organisation-wide.</span>
                    <Button onClick={() => save({ private: true })}>Make private</Button>
                    <IconButton title="Dismiss" onClick={() => setSuggest(false)}>
                        <X />
                    </IconButton>
                </Notice>
            )}
        </>
    );
}
