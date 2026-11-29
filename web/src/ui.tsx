import { RouteFields, TransportWarning } from './git-routing';
import { GitAccess } from './git-connections';
import { RepositoryEditor, TriggerEditor } from './triggers';
import { MarkdownField } from './markdown-editor';
import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, Check, ChevronDown, Copy, Info, LoaderCircle, X } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export type Data = Record<string, any>;
export async function api(op: string, data: Data = {}, auth = false) {
    const response = await fetch(`/${auth ? 'auth' : 'api'}/${op}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || response.statusText);
    return result;
}

export async function confirmMembershipChange(op: string, data: Data) {
    if (!['member.remove', 'group.remove', 'account.role'].includes(op)) return true;
    const { affected } = await api(op, { ...data, preview: true });
    if (!affected.length) return true;
    if (
        !window.confirm(
            'Hosted Git access will pause for these repositories until another member takes over:\n\n' +
                affected.join('\n') +
                '\n\nContinue?',
        )
    )
        return false;
    data.confirm = true;
    return true;
}
export function Brand() {
    return <img className="brand-mark" src="/rally.svg" alt="" />;
}
export function Avatar({
    name,
    small = false,
    agent = false,
}: {
    name: string;
    small?: boolean;
    agent?: boolean;
}) {
    const hash = [...name].reduce((n, c) => n + c.charCodeAt(0), 0);
    const colors = ['plum', 'sage', 'sand', 'blue', 'clay'];
    return (
        <span className={`avatar ${small ? 'small' : ''} ${agent ? 'agent' : colors[hash % colors.length]}`}>
            {agent
                ? '✳︎'
                : name
                      .trim()
                      .split(/\s+/)
                      .slice(0, 2)
                      .map((s) => s[0]?.toUpperCase())
                      .join('')}
        </span>
    );
}
export function Body({ text, links = [] }: { text: string; links?: any[] }) {
    function linkedReferences() {
        return (tree: any) => {
            const visit = (node: any) => {
                if (!Array.isArray(node.children) || ['link', 'code', 'inlineCode'].includes(node.type))
                    return;
                node.children = node.children.flatMap((c: any) => {
                    if (c.type !== 'text') {
                        visit(c);
                        return [c];
                    }
                    let parts = [c];
                    for (const link of links.filter((l) => l?.label && l?.target)) {
                        parts = parts.flatMap((part) => {
                            if (part.type !== 'text') return [part];
                            const pieces = part.value.split(link.label);
                            return pieces.flatMap((value: string, i: number) => [
                                ...(i
                                    ? [
                                          {
                                              type: 'link',
                                              url:
                                                  '#' +
                                                  (link.target.startsWith('th_') ? 'thread/' : 'mission/') +
                                                  encodeURIComponent(link.target),
                                              children: [{ type: 'text', value: link.label }],
                                          },
                                      ]
                                    : []),
                                { type: 'text', value },
                            ]);
                        });
                    }
                    return parts;
                });
            };
            visit(tree);
        };
    }
    return (
        <div className="markdown">
            <Markdown
                remarkPlugins={[remarkGfm, linkedReferences]}
                components={{
                    a: (props) => (
                        <a
                            {...props}
                            rel="noreferrer"
                            target={props.href?.startsWith('#') ? undefined : '_blank'}
                        />
                    ),
                }}
            >
                {text}
            </Markdown>
        </div>
    );
}
export function IconButton({ title, children, onClick, disabled = false }: any) {
    return (
        <button
            type="button"
            className="icon-button"
            title={title}
            aria-label={title}
            disabled={disabled}
            onClick={onClick}
        >
            {children}
        </button>
    );
}
export function Modal({ title, onClose, onDialog, children, wide = false }: any) {
    const ref = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        ref.current?.showModal();
        onDialog?.(ref.current);
        return () => onDialog?.(null);
    }, [onDialog]);
    return (
        <dialog
            ref={ref}
            aria-label={title}
            className={wide ? 'dialog wide' : 'dialog'}
            onCancel={onClose}
            onClick={(e) => {
                if (e.target === ref.current) {
                    const r = ref.current!.getBoundingClientRect();
                    if (
                        e.clientX < r.left ||
                        e.clientX > r.right ||
                        e.clientY < r.top ||
                        e.clientY > r.bottom
                    )
                        onClose();
                }
            }}
        >
            <div className="dialog-head">
                <h2>{title}</h2>
                <IconButton title="Close" onClick={onClose}>
                    <X />
                </IconButton>
            </div>
            {children}
        </dialog>
    );
}
export type Field = {
    key: string;
    label: string;
    type?: string;
    when?: string;
    values?: string[];
    placeholder?: string;
    suggestions?: string[];
    required?: boolean;
    options?: { value: string; label: string }[];
};
export type Form = {
    title: string;
    fields: Field[];
    op?: string;
    initial?: Data;
    submit?: string;

    reveal?: string;
};
export function Editor({
    form,
    close,
    changed,
    saved,
    parent,
}: {
    form: Form;
    close: () => void;
    changed: () => void;
    saved: (r: Data) => void;
    parent: string;
}) {
    const [data, setData] = useState<Data>({
        ...Object.fromEntries(
            form.fields.filter((f) => f.options?.length).map((f) => [f.key, f.options![0].value]),
        ),
        ...form.initial,
    });
    const [busy, setBusy] = useState(false),
        [error, setError] = useState(''),
        [secret, setSecret] = useState('');
    async function submit(e: React.FormEvent) {
        e.preventDefault();
        setError('');
        setBusy(true);
        try {
            const send = { ...data };
            for (const f of form.fields) if (f.type === 'json') send[f.key] = JSON.parse(send[f.key] || '[]');
            if (form.fields.some((f) => f.type === 'markdown' && f.required && !send[f.key]?.trim()))
                throw Error('Write the skill instructions before saving.');
            if (!(await confirmMembershipChange(form.op!, send))) return;
            if (form.op === 'mission.bootstrap') {
                const topic = await api('topic.create', { slug: send.slug, name: send.topicName });
                send.topic = topic.slug;
            }
            const r = await api(form.op === 'mission.bootstrap' ? 'mission.create' : form.op!, send);
            changed();

            if (form.reveal && r[form.reveal]) setSecret(r[form.reveal]);
            else saved(r);
        } catch (e: any) {
            setError(e.message);
        } finally {
            setBusy(false);
        }
    }
    return (
        <section className="editor-page">
            <div className="editor-inner">
                <button className="editor-back" type="button" onClick={close}>
                    <ArrowLeft />
                    Back to {parent}
                </button>
                <h1>{form.title}</h1>
                {secret ? (
                    <div className="form">
                        <p>Copy this value before closing.</p>
                        <code className="secret">{secret}</code>
                        <button onClick={() => navigator.clipboard.writeText(secret)}>
                            <Copy />
                            Copy
                        </button>
                    </div>
                ) : (
                    <form className="form" onSubmit={submit}>
                        {form.fields
                            .filter((f) => !f.when || f.values?.includes(data[f.when]))
                            .map((f) =>
                                f.type === 'git-route' ? (
                                    <RouteFields key={f.key} data={data} change={setData} />
                                ) : f.type === 'triggers' ? (
                                    <TriggerEditor
                                        key={f.key}
                                        value={data[f.key] || []}
                                        change={(v) => setData({ ...data, [f.key]: v })}
                                    />
                                ) : f.type === 'repositories' ? (
                                    <RepositoryEditor
                                        share={form.op?.startsWith('mission.')}
                                        key={f.key}
                                        value={data[f.key] || []}
                                        change={(v) => setData({ ...data, [f.key]: v })}
                                    />
                                ) : f.type === 'git-access' ? (
                                    <GitAccess
                                        key={f.key}
                                        remote={data.remote || ''}
                                        connection={data.connection}
                                        confirmed={data.confirm}
                                        readOnly={data.read_only || form.op === 'repo.attach'}
                                        share={form.op?.startsWith('repo.')}
                                        change={(connection, confirm) =>
                                            setData((old) => ({ ...old, connection, confirm }))
                                        }
                                    />
                                ) : f.type === 'checkbox' ? (
                                    <label key={f.key} className="check-field">
                                        <input
                                            type="checkbox"
                                            required={f.required}
                                            checked={!!data[f.key]}
                                            onChange={(e) => setData({ ...data, [f.key]: e.target.checked })}
                                        />
                                        {f.label}
                                    </label>
                                ) : f.type === 'markdown' ? (
                                    <div key={f.key} className="editor-field">
                                        <span>{f.label}</span>
                                        <MarkdownField
                                            label={f.label}
                                            value={data[f.key] || ''}
                                            change={(v) => setData((old) => ({ ...old, [f.key]: v }))}
                                        />
                                    </div>
                                ) : f.type === 'swatches' ? (
                                    <fieldset className="swatches" key={f.key}>
                                        <legend>{f.label}</legend>
                                        {f.options?.map((o) => (
                                            <label key={o.value}>
                                                <input
                                                    type="radio"
                                                    name={f.key}
                                                    aria-label={o.label}
                                                    checked={data[f.key] === o.value}
                                                    onChange={() => setData({ ...data, [f.key]: o.value })}
                                                />
                                                <span
                                                    aria-hidden="true"
                                                    className={'status-dot ' + o.value}
                                                />
                                                {o.label}
                                            </label>
                                        ))}
                                    </fieldset>
                                ) : (
                                    <label key={f.key}>
                                        {f.label}
                                        {f.options ? (
                                            <select
                                                value={data[f.key] ?? ''}
                                                onChange={(e) =>
                                                    setData({
                                                        ...data,
                                                        ...(f.key === 'remote'
                                                            ? { connection: undefined, confirm: false }
                                                            : {}),
                                                        [f.key]: e.target.value,
                                                    })
                                                }
                                            >
                                                {f.options.map((o) => (
                                                    <option key={o.value} value={o.value}>
                                                        {o.label}
                                                    </option>
                                                ))}
                                            </select>
                                        ) : f.type === 'area' || f.type === 'json' ? (
                                            <textarea
                                                required={f.required}
                                                placeholder={f.placeholder}
                                                rows={5}
                                                value={data[f.key] ?? ''}
                                                onChange={(e) =>
                                                    setData({
                                                        ...data,
                                                        ...(f.key === 'remote'
                                                            ? { connection: undefined, confirm: false }
                                                            : {}),
                                                        [f.key]: e.target.value,
                                                    })
                                                }
                                            />
                                        ) : (
                                            <input
                                                required={f.required}
                                                type={f.type || 'text'}
                                                list={f.suggestions ? f.key + '-suggestions' : undefined}
                                                placeholder={f.placeholder}
                                                value={data[f.key] ?? ''}
                                                onChange={(e) =>
                                                    setData({
                                                        ...data,
                                                        ...(f.key === 'remote'
                                                            ? { connection: undefined, confirm: false }
                                                            : {}),
                                                        [f.key]: e.target.value,
                                                    })
                                                }
                                            />
                                        )}
                                        {f.suggestions && (
                                            <datalist id={f.key + '-suggestions'}>
                                                {f.suggestions.map((value) => (
                                                    <option key={value} value={value} />
                                                ))}
                                            </datalist>
                                        )}
                                    </label>
                                ),
                            )}
                        {(form.op === 'connection.create' || form.op === 'connection.update') && (
                            <TransportWarning url={data.host} />
                        )}
                        {error && (
                            <p role="alert" className="error">
                                {error}
                            </p>
                        )}
                        <div className="form-actions">
                            <button type="button" onClick={close}>
                                Cancel
                            </button>
                            <button className="primary" disabled={busy}>
                                {busy ? <LoaderCircle className="spin" /> : <Check />}
                                {form.submit || 'Save'}
                            </button>
                        </div>
                    </form>
                )}
            </div>
        </section>
    );
}
function BootstrapSecretField() {
    const [hint, setHint] = useState<'preview' | 'pinned' | null>(null);
    const open = hint !== null;
    useEffect(() => {
        if (!open) return;
        const dismiss = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setHint(null);
        };
        document.addEventListener('keydown', dismiss);
        return () => document.removeEventListener('keydown', dismiss);
    }, [open]);
    return (
        <div className="auth-secret-field">
            <div className="field-caption">
                <label htmlFor="bootstrap-secret">Server bootstrap secret</label>
                <span
                    className="field-help-trigger"
                    onPointerEnter={(event) => {
                        if (event.pointerType === 'mouse') setHint((current) => current ?? 'preview');
                    }}
                    onPointerLeave={() => setHint((current) => (current === 'preview' ? null : current))}
                >
                    <button
                        type="button"
                        className="icon-button field-help"
                        aria-label="Where to find the server bootstrap secret"
                        aria-describedby="bootstrap-secret-help"
                        onFocus={(event) => {
                            if (event.currentTarget.matches(':focus-visible')) setHint('preview');
                        }}
                        onBlur={() => setHint(null)}
                        onClick={(event) => {
                            event.currentTarget.focus();
                            setHint((current) => (current === 'pinned' ? null : 'pinned'));
                        }}
                    >
                        <Info />
                    </button>
                    <span
                        id="bootstrap-secret-help"
                        className="field-tooltip"
                        role="tooltip"
                        aria-hidden={!open}
                    >
                        Enter the value of <code>RALLY_BOOTSTRAP_SECRET</code>, the environment variable set
                        when your Rally server started.
                    </span>
                </span>
            </div>
            <input
                id="bootstrap-secret"
                aria-describedby="bootstrap-secret-help"
                name="code"
                type="password"
                required
            />
        </div>
    );
}

export function Auth({ done }: { done: () => void }) {
    const [status, setStatus] = useState<Data>({}),
        [mode, setMode] = useState('login'),
        [error, setError] = useState(''),
        [busy, setBusy] = useState(false);
    useEffect(() => {
        api('status', {}, true)
            .then((s) => {
                setStatus(s);
                if (s.setup) setMode('bootstrap');
            })
            .catch((e) => setError(e.message));
    }, []);
    const title =
        mode === 'bootstrap'
            ? 'Create your workspace'
            : mode === 'register'
              ? 'Join your team'
              : 'Welcome back';
    return (
        <main className="auth-page">
            <div className="auth-card">
                <div className="brand auth-brand">
                    <Brand /> Rally
                </div>
                <h1>{title}</h1>
                <form
                    className="form"
                    onSubmit={async (e) => {
                        e.preventDefault();
                        setError('');
                        setBusy(true);
                        try {
                            await api(mode, Object.fromEntries(new FormData(e.currentTarget)), true);
                            done();
                        } catch (e: any) {
                            setError(e.message);
                        } finally {
                            setBusy(false);
                        }
                    }}
                >
                    {mode !== 'login' && (
                        <label>
                            Display name
                            <input name="name" autoComplete="name" required autoFocus />
                        </label>
                    )}
                    <label>
                        Email
                        <input
                            name="email"
                            type="email"
                            autoComplete="username"
                            autoFocus={mode === 'login'}
                            required
                        />
                    </label>
                    <label>
                        Password
                        <input
                            name="password"
                            type="password"
                            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                            required
                            minLength={mode === 'login' ? 1 : 10}
                        />
                    </label>
                    {mode === 'bootstrap' && <BootstrapSecretField />}
                    {mode === 'register' && (
                        <label>
                            Invitation code
                            <input name="code" type="password" required />
                        </label>
                    )}
                    {error && (
                        <p role="alert" className="error">
                            {error}
                        </p>
                    )}
                    <button className="primary" disabled={busy}>
                        {busy
                            ? 'Please wait…'
                            : mode === 'bootstrap'
                              ? 'Create admin account'
                              : mode === 'login'
                                ? 'Sign in'
                                : 'Create account'}
                        <ArrowUpRight />
                    </button>
                </form>
                {status.oidc && (
                    <a className="button" href="/auth/oidc/start">
                        Continue with single sign-on
                    </a>
                )}
                {!status.setup && (
                    <button
                        className="text-button"
                        onClick={() => setMode(mode === 'login' ? 'register' : 'login')}
                    >
                        {mode === 'login' ? 'Use an invitation' : 'Back to sign in'}
                    </button>
                )}
            </div>
        </main>
    );
}
export function EmptyState({
    icon,
    title,
    children,
}: {
    icon: React.ReactNode;
    title: string;
    children?: React.ReactNode;
}) {
    return (
        <div className="empty">
            <span className="empty-icon" aria-hidden="true">
                {icon}
            </span>
            <h3>{title}</h3>
            {children}
        </div>
    );
}

export function Section({ title, children, action }: any) {
    return (
        <section className="detail-section">
            <header>
                <h3>{title}</h3>
                {action}
            </header>
            {children}
        </section>
    );
}
export const options = (rows: any[], value = 'id') =>
    rows.map((r) => ({ value: r[value], label: r.name || r.title || r[value] }));
export const required = (key: string, label: string, type = 'text'): Field => ({
    key,
    label,
    type,
    required: true,
});
export const choice = (key: string, label: string, items: any[]): Field => ({
    key,
    label,
    options: items,
    required: true,
});
