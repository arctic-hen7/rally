import { Crumb, FieldError, TopBar } from './components/layout';
import { StatusDot } from './components/identity';
import { Button, IconButton, Input, Select, Textarea, CheckLabel, FieldLabel } from './components/controls';
import {
    lazy,
    Suspense,
    useState,
    type FormEvent,
    type ChangeEvent,
    type Dispatch,
    type SetStateAction,
} from 'react';
import { ArrowLeft, Check, Copy, LoaderCircle } from 'lucide-react';
import { RouteFields, TransportWarning } from './git-routing';
import { GitAccess } from './git-connections';
import { TriggerEditor } from './triggers';
import { CheckoutFields, RepositoryEditor, type Checkout } from './repositories';
import { FolderListEditor, FolderPicker } from './folders';
import { api, confirmMembershipChange, type Data } from './api';
import type { Field, Form } from './forms';
import { ModelFields } from './models';
import { SkillPicker } from './skills';

const MarkdownField = lazy(() => import('./markdown-editor'));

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
    async function submit(e: FormEvent) {
        e.preventDefault();
        setError('');
        setBusy(true);
        try {
            const send = { ...data };
            for (const f of form.fields) if (f.type === 'json') send[f.key] = JSON.parse(send[f.key] || '[]');
            if (form.fields.some((f) => f.type === 'markdown' && f.required && !send[f.key]?.trim()))
                throw Error('Write the skill instructions before saving.');
            if (!(await confirmMembershipChange(form.op!, send))) return;
            const r = await api(form.op!, send);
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
        <>
            <TopBar>
                <IconButton className="-ms-1.5" title={'Back to ' + parent} onClick={close}>
                    <ArrowLeft />
                </IconButton>
                <Crumb>{parent}</Crumb>
                <h1>{form.title}</h1>
            </TopBar>
            <section className="editor-page safe-x safe-bottom min-w-0 flex-1 overflow-auto overscroll-contain pt-6 [--gutter:clamp(1rem,4vw,3rem)] workspace:pt-8">
                <div className="mx-auto max-w-2xl">
                    {form.intro && <p className="mb-5 text-secondary">{form.intro}</p>}
                    {secret ? (
                        <div className="grid justify-items-start gap-4 rounded-panel border border-line bg-surface p-5">
                            <p>Copy this value before closing.</p>
                            <code className="secret max-w-full rounded-control bg-sidebar p-3 wrap-anywhere">
                                {secret}
                            </code>
                            <Button onClick={() => navigator.clipboard.writeText(secret)}>
                                <Copy />
                                Copy
                            </Button>
                        </div>
                    ) : (
                        <form
                            className="grid min-w-0 gap-5 rounded-panel border border-line bg-surface p-5 sm:p-7"
                            onSubmit={submit}
                        >
                            {form.fields
                                .filter((field) => !field.when || field.values?.includes(data[field.when]))
                                .map((field) => (
                                    <EditorField
                                        key={field.key}
                                        field={field}
                                        data={data}
                                        form={form}
                                        setData={setData}
                                    />
                                ))}
                            {(form.op === 'connection.create' || form.op === 'connection.update') && (
                                <TransportWarning url={data.host} />
                            )}
                            {error && <FieldError>{error}</FieldError>}
                            <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-5">
                                <Button type="button" onClick={close}>
                                    Cancel
                                </Button>
                                <Button type="submit" tone="primary" disabled={busy}>
                                    {busy ? (
                                        <LoaderCircle className="animate-spin motion-reduce:animate-none" />
                                    ) : (
                                        <Check />
                                    )}
                                    {form.submit || 'Save'}
                                </Button>
                            </div>
                        </form>
                    )}
                </div>
            </section>
        </>
    );
}

function EditorField({
    field,
    form,
    data,
    setData,
}: {
    field: Field;
    form: Form;
    data: Data;
    setData: Dispatch<SetStateAction<Data>>;
}) {
    const { key, label, type, options, required, placeholder, suggestions } = field;
    const value = data[key];
    const setValue = (next: unknown) => setData((current) => ({ ...current, [key]: next }));
    switch (type) {
        case 'git-route':
            return <RouteFields data={data} change={setData} />;
        case 'triggers':
            return <TriggerEditor value={value || []} change={setValue} />;
        case 'repositories':
            return (
                <RepositoryEditor
                    title={label}
                    share={form.op?.startsWith('mission.')}
                    value={value || []}
                    change={setValue}
                />
            );
        case 'folder':
            return (
                <FolderPicker
                    value={data}
                    share
                    change={(next) => setData((current) => ({ ...current, ...next }))}
                />
            );
        case 'folders':
            return <FolderListEditor value={value || []} change={setValue} />;
        case 'checkout':
            return (
                <CheckoutFields
                    repo={data as Checkout}
                    taken={field.taken ?? []}
                    share
                    change={(repo) => setData((current) => ({ ...current, ...repo }))}
                />
            );
        case 'git-access':
            return (
                <GitAccess
                    remote={data.remote || ''}
                    connection={data.connection}
                    confirmed={data.confirm}
                    readOnly={data.read_only || form.op === 'repo.attach'}
                    share={form.op?.startsWith('repo.')}
                    change={(connection, confirm) =>
                        setData((current) => ({ ...current, connection, confirm }))
                    }
                />
            );
        case 'model':
            return (
                <ModelFields
                    models={field.models ?? []}
                    model={data.model ?? ''}
                    effort={data.effort ?? ''}
                    change={(model, effort) => setData((current) => ({ ...current, model, effort }))}
                />
            );
        case 'skills':
            return (
                <SkillPicker
                    label={label}
                    skills={field.skills ?? []}
                    value={value || []}
                    attached={form.initial?.skills ?? []}
                    confirmed={!!data.confirm_skills}
                    change={(next) => setData((current) => ({ ...current, ...next }))}
                />
            );
        case 'checkbox':
            return (
                <CheckLabel>
                    <input
                        type="checkbox"
                        required={required}
                        checked={!!value}
                        onChange={(e) => setValue(e.target.checked)}
                    />
                    {label}
                </CheckLabel>
            );
        case 'markdown':
            return (
                <div className="grid min-w-0 gap-2">
                    <span className="text-[13px] font-medium text-secondary">{label}</span>
                    <Suspense
                        fallback={
                            <div
                                role="status"
                                className="min-h-64 rounded-control border border-control bg-sidebar p-3 text-muted"
                            >
                                Loading editor…
                            </div>
                        }
                    >
                        <MarkdownField label={label} value={value || ''} change={setValue} />
                    </Suspense>
                </div>
            );
        case 'swatches':
            return (
                <fieldset>
                    <legend className="mb-2 text-[13px] font-medium text-secondary">{label}</legend>
                    <div className="flex flex-wrap gap-2">
                        {options?.map((option) => (
                            <label
                                key={option.value}
                                className="inline-flex cursor-pointer items-center gap-2 rounded-control border border-line px-2.5 py-1.5 text-xs has-checked:border-accent has-checked:bg-selection has-focus-visible:outline-2 has-focus-visible:outline-accent"
                            >
                                <input
                                    type="radio"
                                    className="sr-only"
                                    name={key}
                                    checked={value === option.value}
                                    onChange={() => setValue(option.value)}
                                />
                                <StatusDot color={option.value} />
                                {option.label}
                            </label>
                        ))}
                    </div>
                </fieldset>
            );
    }

    function change(event: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) {
        const next = event.target.value;
        setData((current) => ({
            ...current,
            ...(key === 'remote' ? { connection: undefined, confirm: false } : {}),
            [key]: next,
        }));
    }

    const props = { value: value ?? '', onChange: change };
    const list = suggestions ? key + '-suggestions' : undefined;
    return (
        <FieldLabel>
            {label}
            {options ? (
                <Select {...props}>
                    {options.map((option) => (
                        <option key={option.value} value={option.value}>
                            {option.label}
                        </option>
                    ))}
                </Select>
            ) : type === 'area' || type === 'json' ? (
                <Textarea {...props} rows={5} required={required} placeholder={placeholder} />
            ) : (
                <Input
                    {...props}
                    type={type || 'text'}
                    list={list}
                    required={required}
                    placeholder={placeholder}
                />
            )}
            {suggestions && (
                <datalist id={list}>
                    {suggestions.map((value) => (
                        <option key={value} value={value} />
                    ))}
                </datalist>
            )}
        </FieldLabel>
    );
}
