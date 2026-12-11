import { useState, useEffect } from 'react';
import { AudioLines, Bell, Check, KeyRound, Plus, Users } from 'lucide-react';
import { api, type Data } from './api';
import { choice, options, required, type Form } from './forms';
import { GitConnections } from './git-connections';
import { GitRoutes } from './git-routing';
import { ModelSettings } from './access';
import { FolderSettings } from './folders';
import { Avatar, StatusDot } from './components/identity';
import { Actions, Button, CheckLabel, FieldLabel, Input, Select } from './components/controls';
import { Page, Section, SettingRow, TopBar } from './components/layout';

// What an administrator should know about the server's configuration file, if anything
export function serverNotice(status?: Data | null) {
    if (status?.error)
        return `${status.path} has an error, so the previous settings remain in effect: ${status.error}`;
    if (status?.restart?.length)
        return `The server needs a restart to apply edited settings: ${status.restart.join(', ')}`;
    return '';
}

// A quiet marker that reveals its notice on hover
export function ServerBadge({ status, className = '' }: { status?: Data | null; className?: string }) {
    const notice = serverNotice(status);
    if (!notice) return null;
    return (
        <span
            role="img"
            aria-label={notice}
            title={notice}
            className={'inline-block size-2 shrink-0 rounded-full bg-warning ' + className}
        />
    );
}

const accountRoles = [
    { value: 'member', label: 'Member' },
    { value: 'admin', label: 'Admin' },
];
const statusFields = [
    required('name', 'Status name'),
    {
        key: 'color',
        label: 'Color',
        type: 'swatches',
        options: ['slate', 'blue', 'teal', 'amber', 'violet', 'rose', 'green'].map((value) => ({
            value,
            label: value[0].toUpperCase() + value.slice(1),
        })),
    },
];
export function SettingsPage({
    data,
    user,
    edit,
    act,
    revision,
    server,
    exit,
}: {
    data: Data;
    user: Data;
    server?: Data | null;
    edit: (form: Form) => void;
    act: (op: string, data: Data) => Promise<unknown>;
    revision: number;
    exit: () => void;
}) {
    const [error, setError] = useState('');
    const [preferences, setPreferences] = useState<Record<string, boolean>>({});
    useEffect(() => {
        api('inbox.settings')
            .then(setPreferences)
            .catch((e) => setError(e.message));
    }, []);
    async function push() {
        try {
            const reg = await navigator.serviceWorker.ready;
            const existing = await reg.pushManager.getSubscription();
            if (existing) {
                await api('device.unsubscribe', { endpoint: existing.endpoint });
                await existing.unsubscribe();
                setError('Push disabled on this device.');
                return;
            }
            const { key } = await api('device.key');
            if (!key) throw Error('Set the server VAPID keys to enable push notifications.');
            const permission = await Notification.requestPermission();
            if (permission !== 'granted') throw Error('Push permission was not granted.');
            const raw = atob(key.replace(/-/g, '+').replace(/_/g, '/'));
            const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
            const sub = await reg.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: bytes,
            });
            await api('device.subscribe', { subscription: sub.toJSON() });
            setError('Push enabled on this device.');
        } catch (e: any) {
            setError(e.message);
        }
    }
    return (
        <>
            <TopBar>
                <h1>Settings</h1>
                <ServerBadge status={server} />
            </TopBar>
            <Page narrow>
                <GitConnections revision={revision} edit={edit} />
                <FolderSettings data={data} />
                {(user.owner || user.admin) && <GitRoutes edit={edit} revision={revision} />}
                {(user.owner || user.admin) && <ModelSettings />}
                {(user.owner || user.admin) && <VoiceSettings voice={data.voice} act={act} />}
                <Section title="Account">
                    <SettingRow>
                        <Avatar name={user.name} />
                        <div className="grid gap-0.5">
                            <b>{user.name}</b>
                            <small>
                                {user.owner ? 'Organisation owner' : user.admin ? 'Admin' : 'Member'}
                            </small>
                        </div>
                    </SettingRow>
                    <Actions>
                        <Button
                            onClick={() =>
                                edit({
                                    title: 'Create CLI token',
                                    op: 'token.create',
                                    fields: [required('name', 'Token name')],
                                    reveal: 'token',
                                })
                            }
                        >
                            <KeyRound />
                            Create CLI token
                        </Button>
                        <Button onClick={push}>
                            <Bell />
                            Toggle push on this device
                        </Button>
                        <Button onClick={exit}>Sign out</Button>
                    </Actions>
                    {error && <p role="status">{error}</p>}
                </Section>
                <Section title="Push notifications">
                    {Object.entries({
                        mentions: 'Direct mentions',
                        questions: 'Agent questions',
                        outcomes: 'Agent outcomes',
                        following: 'Followed threads',
                    }).map(([key, label]) => (
                        <CheckLabel key={key}>
                            <input
                                type="checkbox"
                                checked={preferences[key] ?? true}
                                onChange={async (event) => {
                                    try {
                                        setPreferences(
                                            await api('inbox.settings', {
                                                settings: { [key]: event.target.checked },
                                            }),
                                        );
                                    } catch (e: any) {
                                        setError(e.message);
                                    }
                                }}
                            />
                            {label}
                        </CheckLabel>
                    ))}
                    <small>Applies to all your subscribed devices.</small>
                </Section>
                {(user.owner || user.admin) && (
                    <Section
                        title="Mission statuses"
                        action={
                            <Button
                                onClick={() =>
                                    edit({
                                        title: 'New mission status',
                                        op: 'status.create',
                                        fields: statusFields,
                                        submit: 'Create status',
                                    })
                                }
                            >
                                <Plus />
                                New status
                            </Button>
                        }
                    >
                        {data.statuses.map((status: any) => (
                            <SettingRow key={status.id}>
                                <StatusDot color={status.color} />
                                <strong>{status.name}</strong>
                                {status.id === 'open' && <small>Initial status</small>}
                                <span className="flex-1" />
                                <Button
                                    onClick={() =>
                                        edit({
                                            title: 'Edit mission status',
                                            op: 'status.update',
                                            initial: {
                                                status: status.id,
                                                name: status.name,
                                                color: status.color,
                                            },
                                            fields: statusFields,
                                        })
                                    }
                                >
                                    Edit
                                </Button>
                                {status.id !== 'open' && (
                                    <Button onClick={() => act('status.remove', { status: status.id })}>
                                        Remove
                                    </Button>
                                )}
                            </SettingRow>
                        ))}
                    </Section>
                )}
                {user.owner && (
                    <Section title="Account roles">
                        {data.people
                            .filter((p: any) => p.kind === 'user')
                            .map((p: any) => (
                                <SettingRow key={p.id}>
                                    <Avatar name={p.name} small />
                                    <strong>{p.name}</strong>
                                    <span className="flex-1" />
                                    {p.owner ? (
                                        <small>Organisation owner</small>
                                    ) : (
                                        <Select
                                            aria-label={'Role for ' + p.name}
                                            value={p.admin ? 'admin' : 'member'}
                                            onChange={(e) =>
                                                act('account.role', { person: p.id, role: e.target.value })
                                            }
                                        >
                                            {accountRoles.map((r) => (
                                                <option key={r.value} value={r.value}>
                                                    {r.label}
                                                </option>
                                            ))}
                                        </Select>
                                    )}
                                </SettingRow>
                            ))}
                    </Section>
                )}
                {(user.owner || user.admin) && (
                    <Section title="Organisation">
                        <Actions>
                            {user.owner && (
                                <Button
                                    onClick={() =>
                                        edit({
                                            title: 'Invite a teammate',
                                            op: 'account.invite',
                                            fields: [
                                                required('email', 'Email', 'email'),
                                                choice('role', 'Account role', accountRoles),
                                            ],
                                            reveal: 'code',
                                        })
                                    }
                                >
                                    Invite user
                                </Button>
                            )}
                            <Button
                                onClick={() =>
                                    edit({
                                        title: 'Create service account',
                                        op: 'account.service',
                                        fields: [required('name', 'Account name')],
                                        reveal: 'token',
                                    })
                                }
                            >
                                New service account
                            </Button>
                            <Button
                                onClick={() =>
                                    edit({
                                        title: 'Create group',
                                        op: 'group.create',
                                        fields: [required('name', 'Group name')],
                                    })
                                }
                            >
                                New group
                            </Button>
                        </Actions>
                        {data.groups.map((g: any) => (
                            <SettingRow key={g.id}>
                                <Users />
                                <div className="me-auto grid gap-0.5">
                                    <b>{g.name}</b>
                                    <small>{g.members.length} members</small>
                                </div>
                                <Button
                                    onClick={() =>
                                        edit({
                                            title: 'Add group member',
                                            op: 'group.add',
                                            initial: { group: g.id },
                                            fields: [choice('person', 'User', options(data.people))],
                                        })
                                    }
                                >
                                    Add
                                </Button>
                                {g.members.length > 0 && (
                                    <Button
                                        onClick={() =>
                                            edit({
                                                title: 'Remove group member',
                                                op: 'group.remove',
                                                initial: { group: g.id },
                                                fields: [
                                                    choice(
                                                        'person',
                                                        'User',
                                                        options(
                                                            data.people.filter((p: any) =>
                                                                g.members.includes(p.id),
                                                            ),
                                                        ),
                                                    ),
                                                ],
                                            })
                                        }
                                    >
                                        Remove
                                    </Button>
                                )}
                            </SettingRow>
                        ))}
                    </Section>
                )}
            </Page>
        </>
    );
}

// Realtime voice providers; others join this list as Rally supports them
const voiceProviders = [{ id: 'openai', name: 'OpenAI', model: 'GPT-Live-1.1' }];

function VoiceSettings({ voice, act }: { voice: Data; act: (op: string, data: Data) => Promise<unknown> }) {
    const [provider, setProvider] = useState(voice.provider ?? voiceProviders[0].id),
        [key, setKey] = useState(''),
        [message, setMessage] = useState('');
    const configured = voice.provider === provider;
    async function save(change: Data, done: string) {
        setMessage('');
        if (await act('voice.settings', change)) {
            setKey('');
            setMessage(done);
        }
    }
    return (
        <Section title="Live voice">
            <p>
                Talk with agents in real time. A voice model holds the conversation and hands work to the
                agent.
            </p>
            <div role="radiogroup" aria-label="Voice provider" className="grid gap-2 sm:grid-cols-2">
                {voiceProviders.map((p) => (
                    <button
                        key={p.id}
                        type="button"
                        role="radio"
                        aria-checked={provider === p.id}
                        onClick={() => setProvider(p.id)}
                        className="flex items-center gap-3 rounded-panel border border-control bg-elevated p-3 text-left transition-colors hover:bg-hover aria-checked:border-accent aria-checked:bg-selection"
                    >
                        <AudioLines className="size-5 shrink-0 text-accent" />
                        <span className="grid min-w-0 flex-1">
                            <strong className="text-sm text-ink">{p.name}</strong>
                            <small className="text-muted">{p.model}</small>
                        </span>
                        {provider === p.id && <Check className="size-4 text-accent" />}
                    </button>
                ))}
                <div className="flex items-center rounded-panel border border-dashed border-line p-3 text-muted">
                    More providers coming soon
                </div>
            </div>
            <form
                className="grid min-w-0 max-w-xl gap-3"
                onSubmit={(e) => {
                    e.preventDefault();
                    save({ provider, key }, 'Saved.');
                }}
            >
                <FieldLabel>
                    API key
                    <Input
                        type="password"
                        autoComplete="off"
                        required
                        value={key}
                        placeholder={configured ? 'Saved · enter a new key to replace it' : 'sk-…'}
                        onChange={(e) => setKey(e.target.value)}
                    />
                </FieldLabel>
                <Actions>
                    <Button type="submit" disabled={!key}>
                        <KeyRound />
                        {configured ? 'Replace key' : 'Save key'}
                    </Button>
                    {voice.provider && (
                        <Button tone="danger" onClick={() => save({ provider: null }, 'Live voice is off.')}>
                            Turn off live voice
                        </Button>
                    )}
                </Actions>
                {message && <small role="status">{message}</small>}
                {!voice.dictation && (
                    <small className="text-muted">
                        Dictation needs the harness to be signed in with an API key or a ChatGPT account.
                    </small>
                )}
            </form>
        </Section>
    );
}
