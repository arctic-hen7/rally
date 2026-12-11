import { useEffect, useState } from 'react';
import { ChevronRight, FolderOpen, Plus, X } from 'lucide-react';
import { api } from './api';
import { Actions, Button, CheckLabel, FieldLabel, IconButton, Input, Select } from './components/controls';
import { FieldError, FieldGroup, Section, SettingRow } from './components/layout';

export type FolderChoice = {
    folder?: string;
    path?: string;
    name?: string;
    writable?: boolean;
    confirm?: boolean;
};
type Folder = {
    id: string;
    name: string;
    owner_name: string;
    private: boolean;
    writable: boolean;
    configured: boolean;
    error?: string;
    manage: boolean;
};

function useFolders(revision = 0) {
    const [folders, setFolders] = useState<Folder[] | null>(null),
        [error, setError] = useState('');
    useEffect(() => {
        api('folder.list')
            .then(setFolders)
            .catch((e) => setError(e.message));
    }, [revision]);
    return { folders, error };
}

const segments = (path = '') => path.split('/').filter(Boolean);

// A folder, the directory within it and how it appears in a workspace. With `share`, the person
// confirms delegating it to everyone in the mission.
export function FolderPicker({
    value,
    change,
    share,
}: {
    value: FolderChoice;
    change: (v: FolderChoice) => void;
    share?: boolean;
}) {
    const { folders, error } = useFolders();
    const [directories, setDirectories] = useState<string[]>([]),
        [browseError, setBrowseError] = useState('');
    const folder = folders?.find((f) => f.id === value.folder || f.name === value.folder);
    const path = segments(value.path);
    useEffect(() => {
        if (folders?.length && !folder) change({ ...value, folder: folders[0].id, path: '' });
    }, [folders, folder]);
    useEffect(() => {
        if (!folder) return;
        let live = true;
        setBrowseError('');
        api('folder.browse', { folder: folder.id, path: value.path || '' })
            .then((r) => live && setDirectories(r.directories))
            .catch((e) => live && (setDirectories([]), setBrowseError(e.message)));
        return () => {
            live = false;
        };
    }, [folder?.id, value.path]);
    if (error) return <FieldError>{error}</FieldError>;
    if (!folders) return <p className="text-muted">Loading folders…</p>;
    if (!folders.length)
        return (
            <p className="text-muted">
                No folders are available to you. The operator configures folders, and their owners share them.
            </p>
        );
    const open = (next: string[]) => change({ ...value, path: next.join('/'), confirm: false });
    const writable = !!value.writable && !!folder?.writable;
    return (
        <div className="grid min-w-0 gap-3">
            <FieldLabel>
                Folder
                <Select
                    value={folder?.id ?? ''}
                    onChange={(e) => change({ ...value, folder: e.target.value, path: '', confirm: false })}
                >
                    {folders.map((f) => (
                        <option key={f.id} value={f.id}>
                            {f.name}
                            {f.manage ? '' : ' · ' + f.owner_name}
                        </option>
                    ))}
                </Select>
            </FieldLabel>
            <div className="grid min-w-0 gap-1.5">
                <span className="text-[13px] font-medium text-secondary">Directory</span>
                <nav
                    aria-label="Directory"
                    className="flex min-w-0 flex-wrap items-center gap-0.5 text-sm [&_svg]:size-3.5 [&_svg]:text-muted"
                >
                    {[folder?.name ?? '', ...path].map((part, i) => (
                        <span key={i} className="inline-flex items-center gap-0.5">
                            {i > 0 && <ChevronRight />}
                            <button
                                type="button"
                                className="rounded-control px-1.5 py-0.5 hover:bg-hover aria-[current]:font-medium aria-[current]:text-ink"
                                aria-current={i === path.length ? 'location' : undefined}
                                onClick={() => open(path.slice(0, i))}
                            >
                                {part}
                            </button>
                        </span>
                    ))}
                </nav>
                <div className="grid max-h-48 min-w-0 overflow-auto rounded-control border border-line">
                    {directories.map((d) => (
                        <button
                            type="button"
                            key={d}
                            className="flex min-w-0 items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-hover [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted"
                            onClick={() => open([...path, d])}
                        >
                            <FolderOpen />
                            <span className="truncate">{d}</span>
                        </button>
                    ))}
                    {!directories.length && !browseError && (
                        <small className="px-3 py-1.5 text-muted">No directories within</small>
                    )}
                </div>
                {browseError && <FieldError>{browseError}</FieldError>}
            </div>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] items-end gap-3">
                <FieldLabel>
                    Name in the workspace
                    <Input
                        placeholder={path[path.length - 1] ?? folder?.name}
                        value={value.name ?? ''}
                        onChange={(e) => change({ ...value, name: e.target.value })}
                    />
                </FieldLabel>
                <CheckLabel title={folder?.writable ? undefined : 'The operator made this folder read-only'}>
                    <input
                        type="checkbox"
                        disabled={!folder?.writable}
                        checked={writable}
                        onChange={(e) => change({ ...value, writable: e.target.checked, confirm: false })}
                    />
                    Agents may change it
                </CheckLabel>
            </div>
            {share && (
                <CheckLabel>
                    <input
                        type="checkbox"
                        required
                        checked={!!value.confirm}
                        onChange={(e) => change({ ...value, confirm: e.target.checked })}
                    />
                    Let every present and future member here, and their agents,{' '}
                    {writable ? 'read and change' : 'read'} this directory
                </CheckLabel>
            )}
        </div>
    );
}

// The folders a routine mounts beside its repositories
export function FolderListEditor({
    value,
    change,
}: {
    value: FolderChoice[];
    change: (v: FolderChoice[]) => void;
}) {
    return (
        <section className="grid min-w-0 gap-3">
            <h3>Folders</h3>
            {value.map((folder, index) => (
                <FieldGroup key={index}>
                    <header>
                        <FolderOpen />
                        <b>{folder.name || segments(folder.path).pop() || 'Folder'}</b>
                        <span className="flex-1" />
                        <IconButton
                            title="Remove folder"
                            onClick={() => change(value.filter((_, i) => i !== index))}
                        >
                            <X />
                        </IconButton>
                    </header>
                    <FolderPicker
                        value={folder}
                        change={(next) => change(value.map((f, i) => (i === index ? next : f)))}
                    />
                </FieldGroup>
            ))}
            <Actions>
                <Button onClick={() => change([...value, { path: '' }])}>
                    <Plus /> Add folder
                </Button>
            </Actions>
        </section>
    );
}

const describe = (f: any) =>
    [
        f.path ? f.folder_name + '/' + f.path : f.folder_name,
        f.state === 'needs transfer' ? 'Needs transfer' : f.state === 'unavailable' ? 'Unavailable' : f.state,
        f.contributor_name && 'Contributed by ' + f.contributor_name,
    ]
        .filter(Boolean)
        .join(' · ');

// A mission's attached folders
export function MissionFolders({
    m,
    me,
    act,
    attach,
    takeOver,
}: {
    m: any;
    me: any;
    act: (op: string, d: any) => Promise<unknown>;
    attach: () => void;
    takeOver: (f: any) => void;
}) {
    const folders = m.folders || [];
    return (
        <Section
            title="Folders"
            action={
                <IconButton title="Attach folder" onClick={attach}>
                    <Plus />
                </IconButton>
            }
        >
            {!folders.length && <p className="text-muted">Host directories shared with you.</p>}
            {folders.map((f: any) => (
                <div
                    className="grid min-w-0 gap-2 border-b border-line py-2 last:border-0 [&>strong]:flex [&>strong]:items-center [&>strong]:gap-2 [&_svg]:size-4"
                    key={f.name}
                >
                    <strong>
                        <FolderOpen />
                        {f.name}
                    </strong>
                    <small>{describe(f)}</small>
                    {f.unavailable && <FieldError>{f.unavailable}</FieldError>}
                    <Actions>
                        {(f.needs_transfer || f.contributor !== me.id) && (
                            <Button onClick={() => takeOver(f)}>Take over</Button>
                        )}
                        {!f.needs_transfer && f.contributor === me.id && (
                            <Button onClick={() => act('folder.withdraw', { mission: m.id, name: f.name })}>
                                Withdraw my access
                            </Button>
                        )}
                        <Button onClick={() => act('folder.remove', { mission: m.id, name: f.name })}>
                            Detach
                        </Button>
                    </Actions>
                </div>
            ))}
        </Section>
    );
}

// Folders you can use, and their sharing for those you manage
export function FolderSettings({ data }: { data: any }) {
    const [revision, setRevision] = useState(0);
    const { folders, error } = useFolders(revision);
    const [open, setOpen] = useState('');
    if (!folders?.length && !error) return null;
    return (
        <Section title="Folders">
            <small>Host directories the operator configures. Attach one from a mission's details.</small>
            {error && <FieldError>{error}</FieldError>}
            {folders?.map((f) => (
                <div key={f.id} className="grid min-w-0 gap-2 border-b border-line py-2 last:border-0">
                    <SettingRow className="justify-between">
                        <div className="grid min-w-0">
                            <b className="truncate">{f.name}</b>
                            <small>
                                {[
                                    'Owned by ' + f.owner_name,
                                    f.private ? 'Private' : 'Shared',
                                    f.writable ? 'Writable' : 'Read-only',
                                    !f.configured && 'Removed by the operator',
                                ]
                                    .filter(Boolean)
                                    .join(' · ')}
                            </small>
                        </div>
                        {f.manage && (
                            <Button
                                aria-expanded={open === f.id}
                                onClick={() => setOpen(open === f.id ? '' : f.id)}
                            >
                                {open === f.id ? 'Close' : 'Sharing'}
                            </Button>
                        )}
                    </SettingRow>
                    {f.error && <FieldError>{f.error}</FieldError>}
                    {open === f.id && (
                        <FolderSharing folder={f.id} data={data} changed={() => setRevision((n) => n + 1)} />
                    )}
                </div>
            ))}
        </Section>
    );
}

function FolderSharing({ folder, data, changed }: { folder: string; data: any; changed: () => void }) {
    const [shown, setShown] = useState<any>(null),
        [principal, setPrincipal] = useState(''),
        [error, setError] = useState('');
    const save = async (fields: any = {}) => {
        try {
            setShown(
                await api(Object.keys(fields).length ? 'folder.share' : 'folder.show', { folder, ...fields }),
            );
            setError('');
            if (Object.keys(fields).length) changed();
        } catch (e: any) {
            setError(e.message);
        }
    };
    useEffect(() => {
        void save();
    }, [folder]);
    const people = [...data.people, ...data.groups];
    const nameOf = (id: string) => people.find((p: any) => p.id === id)?.name ?? id;
    if (!shown) return error ? <FieldError>{error}</FieldError> : null;
    return (
        <div className="grid min-w-0 gap-2 ps-2">
            <CheckLabel>
                <input
                    type="checkbox"
                    checked={shown.private}
                    onChange={(e) => save({ private: e.target.checked })}
                />
                Private: only you can use this folder
            </CheckLabel>
            {!shown.private && (
                <>
                    <small>
                        Invited people and groups, admins and the organisation owner can use this folder and
                        attach it to missions they can read.
                    </small>
                    {shown.invites.map((id: string) => (
                        <SettingRow key={id}>
                            {nameOf(id)}
                            <IconButton
                                title="Remove invitation"
                                onClick={() =>
                                    save({ invites: shown.invites.filter((s: string) => s !== id) })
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
                                .filter((p: any) => !shown.invites.includes(p.id) && p.id !== shown.owner)
                                .map((p: any) => (
                                    <option value={p.id} key={p.id}>
                                        {p.name}
                                    </option>
                                ))}
                        </Select>
                        <Button
                            disabled={!principal}
                            onClick={() => {
                                void save({ invites: [...shown.invites, principal] });
                                setPrincipal('');
                            }}
                        >
                            Invite
                        </Button>
                    </Actions>
                </>
            )}
            <h4>Attached to</h4>
            {shown.uses.length ? (
                shown.uses.map((u: any) => (
                    <SettingRow key={u.mission + u.name}>
                        <span className="truncate">{u.title ?? u.mission}</span>
                        <small>
                            {[
                                u.path ? u.name + ' · /' + u.path : u.name,
                                u.needs_transfer && 'Needs transfer',
                            ]
                                .filter(Boolean)
                                .join(' · ')}
                        </small>
                    </SettingRow>
                ))
            ) : (
                <small>Not attached anywhere</small>
            )}
            {error && <FieldError>{error}</FieldError>}
        </div>
    );
}
