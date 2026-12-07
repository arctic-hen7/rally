import { Actions, Button, RowButton, Select, CheckLabel, FieldLabel } from './components/controls';
import { TransportLabel, TransportWarning } from './git-routing';
import React, { useEffect, useRef, useState } from 'react';
import { GitBranch, Plus } from 'lucide-react';
import { api } from './api';
import { type Form, required } from './forms';
import { FieldError, Section, FieldGroup } from './components/layout';

type Connection = { id: string; name: string; username: string; origin: string };
type Usage = { type: string; target: string; name: string };

// Access to a remote. An undecided connection (undefined, as opposed to '' for
// anonymous) becomes the first of your connections for the remote's origin;
// with `keep`, a saved record's access stands until its remote changes.
export function GitAccess({
    remote,
    connection,
    confirmed,
    share,
    pending,
    readOnly,
    keep,
    change,
}: {
    remote: string;
    connection?: string;
    confirmed?: boolean;
    share?: boolean;
    pending?: boolean;
    readOnly?: boolean;
    keep?: boolean;
    change: (connection: string, confirm: boolean) => void;
}) {
    const [list, setList] = useState<Connection[]>([]);
    const [error, setError] = useState('');
    useEffect(() => {
        api('connection.list')
            .then(setList)
            .catch((e) => setError(e.message));
    }, []);
    const [preview, setPreview] = useState({ source: '', upstream: '', error: '' });
    useEffect(() => {
        if (!remote) return;
        let current = true;
        const timer = setTimeout(() => {
            api('routing.resolve', { remote })
                .then((r) => {
                    if (current) setPreview({ source: remote, upstream: r.upstream, error: '' });
                })
                .catch((e) => {
                    if (current) setPreview({ source: remote, upstream: '', error: e.message });
                });
        }, 150);
        return () => {
            current = false;
            clearTimeout(timer);
        };
    }, [remote]);
    const resolved = preview.source === remote ? preview.upstream : '';
    let origin = '';
    try {
        origin = new URL(resolved).origin;
    } catch {}
    const resolving = !!remote && !resolved;
    const matches = list.filter((c) => c.origin === origin);
    const saved = useRef(remote);
    const inferred =
        connection === undefined && !(keep && remote === saved.current) ? matches[0]?.id : undefined;
    useEffect(() => {
        if (inferred) change(inferred, false);
    }, [inferred]);
    return (
        <div className="grid min-w-0 gap-2 text-[13px] font-medium text-secondary">
            <TransportWarning url={resolved} credentials={!!connection} />
            <FieldLabel>
                Git connection
                <Select
                    required={pending || resolving}
                    value={pending || resolving ? '' : connection || 'anonymous'}
                    onChange={(e) => change(e.target.value === 'anonymous' ? '' : e.target.value, false)}
                >
                    {(pending || resolving) && (
                        <option value="" disabled>
                            {pending ? 'Choose access to reconnect' : 'Resolving Git destination…'}
                        </option>
                    )}
                    {!resolving && <option value="anonymous">Anonymous · read only</option>}
                    {matches.map((c) => (
                        <option key={c.id} value={c.id}>
                            {c.name} · {c.username}
                        </option>
                    ))}
                </Select>
            </FieldLabel>
            {share && connection && (
                <CheckLabel>
                    <input
                        type="checkbox"
                        required
                        checked={!!confirmed}
                        onChange={(e) => change(connection, e.target.checked)}
                    />
                    Allow current and future mission members and their hosted agents to{' '}
                    {readOnly ? 'fetch from' : 'fetch and push to'} this repository using my connection.
                </CheckLabel>
            )}
            {remote && preview.source === remote && preview.error && (
                <small className="text-danger" role="alert">
                    {preview.error}
                </small>
            )}
            {error && (
                <small className="text-danger" role="alert">
                    {error}
                </small>
            )}
        </div>
    );
}

export function GitConnections({ revision, edit }: { revision: number; edit: (f: Form) => void }) {
    const [list, setList] = useState<Connection[]>([]),
        [selected, select] = useState(''),
        [uses, setUses] = useState<Usage[]>([]),
        [error, setError] = useState('');
    useEffect(() => {
        let live = true;
        api('connection.list')
            .then((v) => {
                if (live) setList(v);
            })
            .catch((e) => {
                if (live) setError(e.message);
            });
        return () => {
            live = false;
        };
    }, [revision]);
    useEffect(() => {
        let live = true;
        setUses([]);
        if (selected)
            api('connection.usage', { connection: selected })
                .then((v) => {
                    if (live) setUses(v);
                })
                .catch((e) => {
                    if (live) setError(e.message);
                });
        return () => {
            live = false;
        };
    }, [selected, revision]);
    return (
        <Section
            title="Git connections"
            action={
                <Button
                    onClick={() =>
                        edit({
                            title: 'New Git connection',
                            op: 'connection.create',
                            fields: [
                                required('name', 'Connection name'),
                                required('host', 'Forge host or origin'),
                                required('username', 'Git username'),
                                required('token', 'Access token', 'password'),
                            ],
                            submit: 'Save connection',
                        })
                    }
                >
                    <Plus />
                    New connection
                </Button>
            }
        >
            {list.length === 0 && <small>Connect a Git account to use private repositories.</small>}
            {list.map((c) => (
                <React.Fragment key={c.id}>
                    <RowButton
                        className="resource-row"
                        aria-expanded={selected === c.id}
                        onClick={() => select(selected === c.id ? '' : c.id)}
                    >
                        <GitBranch />
                        <span className="grid min-w-0 gap-0.5">
                            <strong>{c.name}</strong>
                            <small>
                                {c.username} · {c.origin} <TransportLabel url={c.origin} />
                            </small>
                        </span>
                    </RowButton>
                    {selected === c.id && (
                        <FieldGroup>
                            <strong>Used by</strong>
                            {uses.length === 0 && <small>No attachments</small>}
                            {uses.map((u) => (
                                <div key={u.type + u.target + u.name}>
                                    {u.type} · {u.name} <small>{u.target}</small>
                                </div>
                            ))}
                            <Actions>
                                <Button
                                    onClick={() =>
                                        edit({
                                            title: 'Replace Git token',
                                            op: 'connection.update',
                                            initial: { connection: c.id, host: c.origin },
                                            fields: [required('token', 'New access token', 'password')],
                                        })
                                    }
                                >
                                    Replace token
                                </Button>
                                <Button
                                    onClick={() =>
                                        edit({
                                            title: 'Disconnect ' + c.name,
                                            op: 'connection.remove',
                                            initial: { connection: c.id },
                                            fields: [
                                                {
                                                    key: 'confirm',
                                                    type: 'checkbox',
                                                    required: true,
                                                    label: 'Pause repositories, routines and imported skills using this connection.',
                                                },
                                            ],
                                            submit: 'Disconnect',
                                        })
                                    }
                                >
                                    Disconnect
                                </Button>
                            </Actions>
                        </FieldGroup>
                    )}
                </React.Fragment>
            ))}
            {error && <FieldError>{error}</FieldError>}
        </Section>
    );
}
