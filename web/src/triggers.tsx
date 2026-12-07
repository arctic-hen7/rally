import { GitAccess } from './git-connections';
import { useEffect, useState } from 'react';
import { ChevronRight, Clock3, GitBranch, Plus, X, Webhook } from 'lucide-react';
import { api } from './api';
import { required } from './forms';
import { IconButton, Actions, Button, RowButton, Input, Select, FieldLabel } from './components/controls';
import { Collection, FieldError, SettingRow, FieldGroup } from './components/layout';

type Trigger = { cron?: string; timezone?: string; webhook?: string | null };
type Hook = { id: string; name: string };
function Schedule({ value, change }: { value: Trigger; change: (t: Trigger) => void }) {
    const parse = value.cron?.match(/^(\d+) (\d+) \* \* (\*|MON-FRI)$/);
    const [mode, setMode] = useState(parse ? (parse[3] === '*' ? 'Daily' : 'Weekdays') : 'Custom');
    const time = parse ? [parse[2], parse[1]].map((n) => n.padStart(2, '0')).join(':') : '09:00';
    const [preview, setPreview] = useState('');
    useEffect(() => {
        let live = true;
        const timer = setTimeout(
            () =>
                api('routine.preview', value)
                    .then((dates: string[]) => {
                        if (live)
                            setPreview(
                                dates
                                    .map((d) =>
                                        new Date(d).toLocaleString(undefined, {
                                            timeZone: value.timezone,
                                            weekday: 'short',
                                            hour: 'numeric',
                                            minute: '2-digit',
                                            day: 'numeric',
                                            month: 'short',
                                        }),
                                    )
                                    .join(' · '),
                            );
                    })
                    .catch((e) => {
                        if (live) setPreview(e.message);
                    }),
            180,
        );
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [value.cron, value.timezone]);
    function setSchedule(mode: string, time: string) {
        setMode(mode);
        if (mode !== 'Custom') {
            const [hour, minute] = time.split(':').map(Number);
            change({ ...value, cron: minute + ' ' + hour + ' * * ' + (mode === 'Daily' ? '*' : 'MON-FRI') });
        }
    }
    return (
        <>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-3">
                <FieldLabel>
                    Repeat
                    <Select value={mode} onChange={(e) => setSchedule(e.target.value, time)}>
                        {['Daily', 'Weekdays', 'Custom'].map((n) => (
                            <option key={n}>{n}</option>
                        ))}
                    </Select>
                </FieldLabel>
                {mode === 'Custom' ? (
                    <FieldLabel>
                        Cron expression
                        <Input
                            required
                            value={value.cron}
                            onChange={(e) => change({ ...value, cron: e.target.value })}
                        />
                    </FieldLabel>
                ) : (
                    <FieldLabel>
                        At
                        <Input
                            type="time"
                            required
                            value={time}
                            onChange={(e) => setSchedule(mode, e.target.value)}
                        />
                    </FieldLabel>
                )}
                <FieldLabel>
                    Time zone
                    <Input
                        required
                        value={value.timezone}
                        list="rally-timezones"
                        onChange={(e) => change({ ...value, timezone: e.target.value })}
                    />
                </FieldLabel>
            </div>
            <small>
                {value.cron} · {preview}
            </small>
        </>
    );
}
type Checkout = {
    name: string;
    remote: string;
    branch: string;
    connection?: string;
    confirm?: boolean;
    needs_connection?: boolean;
};

export function RepositoryEditor({
    value,
    change,
    share,
}: {
    share?: boolean;
    value: Checkout[];
    change: (v: Checkout[]) => void;
}) {
    function update(index: number, field: keyof Checkout, text: string) {
        change(
            value.map((repo, i) =>
                i === index
                    ? {
                          ...repo,
                          ...(field === 'remote' ? { connection: undefined, confirm: false } : {}),
                          [field]: text,
                      }
                    : repo,
            ),
        );
    }
    return (
        <section className="grid min-w-0 gap-3">
            <h3>Workspace repositories</h3>
            {value.map((repo, index) => (
                <FieldGroup key={index}>
                    <header>
                        <GitBranch />
                        <b>{repo.name || 'New checkout'}</b>
                        <span className="flex-1" />
                        <IconButton
                            title="Remove checkout"
                            onClick={() => change(value.filter((_, i) => i !== index))}
                        >
                            <X />
                        </IconButton>
                    </header>
                    <FieldLabel>
                        Git remote
                        <Input
                            required
                            placeholder="https://git.example.org/team/scripts.git"
                            value={repo.remote}
                            onChange={(e) => update(index, 'remote', e.target.value)}
                        />
                    </FieldLabel>
                    <GitAccess
                        remote={repo.remote}
                        connection={repo.connection}
                        confirmed={repo.confirm}
                        pending={repo.needs_connection}
                        share={share}
                        change={(connection, confirm) =>
                            change(
                                value.map((r, i) =>
                                    i === index
                                        ? {
                                              ...r,
                                              connection: connection || undefined,
                                              confirm,
                                              needs_connection: false,
                                          }
                                        : r,
                                ),
                            )
                        }
                    />
                    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-3">
                        <FieldLabel>
                            Checkout directory
                            <Input
                                required
                                placeholder="scripts"
                                value={repo.name}
                                onChange={(e) => update(index, 'name', e.target.value)}
                            />
                        </FieldLabel>
                        <FieldLabel>
                            Branch
                            <Input
                                required
                                value={repo.branch}
                                onChange={(e) => update(index, 'branch', e.target.value)}
                            />
                        </FieldLabel>
                    </div>
                </FieldGroup>
            ))}
            <Actions>
                <Button
                    type="button"
                    onClick={() => change([...value, { name: '', remote: '', branch: 'main' }])}
                >
                    <Plus /> Add repository
                </Button>
            </Actions>
        </section>
    );
}

export function TriggerEditor({ value, change }: { value: Trigger[]; change: (v: Trigger[]) => void }) {
    const [hooks, setHooks] = useState<Hook[]>([]);
    const [error, setError] = useState('');
    useEffect(() => {
        api('hook.list')
            .then(setHooks)
            .catch((e) => setError(e.message));
    }, []);
    const update = (i: number, t: Trigger) => change(value.map((old, j) => (i === j ? t : old)));
    return (
        <section className="grid min-w-0 gap-3">
            <h3>Triggers</h3>
            <datalist id="rally-timezones">
                {['UTC', ...((Intl as any).supportedValuesOf?.('timeZone') || [])].map((z) => (
                    <option key={z} value={z} />
                ))}
            </datalist>
            {value.map((t, i) => (
                <FieldGroup key={i}>
                    <header>
                        {t.webhook ? <Webhook /> : <Clock3 />}
                        <b>{t.webhook ? 'Webhook' : 'Schedule'}</b>
                        <span className="flex-1" />
                        <IconButton
                            title="Remove trigger"
                            onClick={() => change(value.filter((_, j) => j !== i))}
                        >
                            <X />
                        </IconButton>
                    </header>
                    {t.webhook ? (
                        <FieldLabel>
                            Endpoint
                            <Select
                                value={t.webhook}
                                onChange={(e) => update(i, { webhook: e.target.value })}
                            >
                                {hooks.map((h) => (
                                    <option key={h.id} value={h.id}>
                                        {h.name}
                                    </option>
                                ))}
                            </Select>
                        </FieldLabel>
                    ) : (
                        <Schedule value={t} change={(v) => update(i, v)} />
                    )}
                </FieldGroup>
            ))}
            <Actions>
                <Button
                    type="button"
                    onClick={() =>
                        change([
                            ...value,
                            {
                                cron: '0 9 * * *',
                                timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
                            },
                        ])
                    }
                >
                    <Plus />
                    Schedule
                </Button>
                <Button
                    type="button"
                    disabled={!hooks.length}
                    title={
                        hooks.length ? 'Add a webhook' : 'Create an endpoint under Routines → Webhooks first'
                    }
                    onClick={() => change([...value, { webhook: hooks[0].id }])}
                >
                    <Plus />
                    Webhook
                </Button>
            </Actions>
            {error && <FieldError>{error}</FieldError>}
        </section>
    );
}

export function Webhooks({ edit, revision, act }: { edit: any; revision: number; act: any }) {
    const [hooks, setHooks] = useState<Hook[]>([]),
        [selected, select] = useState(''),
        [detail, setDetail] = useState<any>(null),
        [error, setError] = useState('');
    useEffect(() => {
        let live = true;
        Promise.all([api('hook.list'), selected ? api('hook.show', { hook: selected }) : null])
            .then(([list, d]) => {
                if (live) {
                    setHooks(list);
                    setDetail(d);
                }
            })
            .catch((e) => {
                if (live) setError(e.message);
            });
        return () => {
            live = false;
        };
    }, [selected, revision]);
    return (
        <Collection
            title="Webhooks"
            empty="No webhooks yet. A webhook lets another service start routines."
            action={
                <Button
                    tone="quiet"
                    onClick={() =>
                        edit({
                            title: 'New webhook',
                            op: 'hook.create',
                            fields: [required('name', 'Webhook name')],
                            submit: 'Create webhook',
                        })
                    }
                >
                    <Plus />
                    New webhook
                </Button>
            }
        >
            {hooks.map((h) => (
                <div key={h.id}>
                    <RowButton
                        className="resource-row rounded-none px-4 py-3 [&>svg:last-child]:ms-auto aria-expanded:[&>svg:last-child]:rotate-90"
                        aria-expanded={selected === h.id}
                        onClick={() => select(selected === h.id ? '' : h.id)}
                    >
                        <Webhook />
                        {h.name}
                        <ChevronRight />
                    </RowButton>
                    {detail?.id === h.id && (
                        <div className="grid gap-3 border-t border-line bg-canvas/40 px-4 py-4 text-[13px] [&>h4]:mt-1 [&>button]:justify-self-start">
                            <code>POST {detail.url}</code>
                            <h4>Sender tokens</h4>
                            {detail.tokens.map((t: any) => (
                                <SettingRow key={t.id}>
                                    {t.name}
                                    <small>
                                        {t.last_used
                                            ? 'Last used ' + new Date(t.last_used).toLocaleString()
                                            : 'Unused'}
                                    </small>
                                    <Button
                                        onClick={() => act('hook.revoke', { hook: selected, token: t.id })}
                                    >
                                        Revoke
                                    </Button>
                                </SettingRow>
                            ))}
                            <Button
                                onClick={() =>
                                    edit({
                                        title: 'New sender token',
                                        op: 'hook.token',
                                        initial: { hook: selected },
                                        fields: [required('name', 'Sender name')],
                                        reveal: 'token',
                                    })
                                }
                            >
                                Generate token
                            </Button>
                            <h4>Subscribed routines</h4>
                            {detail.routines.map((r: Hook) => (
                                <p key={r.id}>{r.name}</p>
                            ))}
                            {!detail.routines.length && <small>No routines attached</small>}
                        </div>
                    )}
                </div>
            ))}
            {error && <FieldError className="px-4 py-3">{error}</FieldError>}
        </Collection>
    );
}
