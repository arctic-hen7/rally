import { ChatComposer } from './chat';
import { FieldError, Panel, PanelBody, PanelHeader } from './components/layout';
import { useEffect, useState } from 'react';
import { useDraft } from './drafts';
import { ChevronRight, CircleHelp, OctagonPause, PanelRightClose, Sparkles } from 'lucide-react';
import { api } from './api';
import { IconButton, Actions, Button, Input, FieldLabel } from './components/controls';
import { Body } from './components/markdown';
import { Avatar } from './components/identity';

function Questions({ q, run, changed }: any) {
    const [answers, setAnswers] = useState<Record<string, string>>({}),
        [error, setError] = useState(''),
        [pending, setPending] = useState(false);
    const native = Array.isArray(q.prompt) ? q.prompt : q.prompt.questions;
    const schema = q.prompt.requestedSchema || q.prompt.schema;
    const list =
        native ||
        Object.entries(schema?.properties || {}).map(([id, v]: any) => ({
            id,
            question: v.title || v.description || id,
            options: v.enum,
        }));
    const fields = list?.length ? list : [{ id: 'answer', question: q.prompt.message || 'Your answer' }];
    return (
        <form
            className="my-4 grid gap-3 rounded-panel border border-accent/25 bg-accent/5 p-4 [&>strong]:flex [&>strong]:items-center [&>strong]:gap-2 [&>button]:justify-self-start"
            onSubmit={async (e) => {
                e.preventDefault();
                setPending(true);
                try {
                    const values = Object.fromEntries(
                        fields.map((f: any, i: number) => [
                            f.id || String(i),
                            schema ? answers[f.id || String(i)] : { answers: [answers[f.id || String(i)]] },
                        ]),
                    );
                    await api('run.answer', { run, question: q.id, answer: values });
                    changed();
                } catch (e: any) {
                    setError(e.message);
                } finally {
                    setPending(false);
                }
            }}
        >
            <strong>
                <CircleHelp size={16} />
                {q.answer ? 'Answered' : q.blocking ? 'Waiting for an answer' : 'Question'}
            </strong>
            {fields.map((f: any, i: number) => {
                const key = f.id || String(i);
                return (
                    <div className="grid gap-2" key={key}>
                        <FieldLabel htmlFor={q.id + key}>{f.question || f.title}</FieldLabel>
                        {q.answer ? (
                            <small>{q.answer[key]?.answers?.join(', ') ?? String(q.answer[key] ?? '')}</small>
                        ) : (
                            <>
                                <Actions>
                                    {f.options?.map((o: any) => (
                                        <Button
                                            type="button"
                                            aria-pressed={answers[key] === (o.label || o)}
                                            tone={answers[key] === (o.label || o) ? 'primary' : 'secondary'}
                                            title={o.description}
                                            key={o.label || o}
                                            onClick={() => setAnswers({ ...answers, [key]: o.label || o })}
                                        >
                                            {o.label || o}
                                        </Button>
                                    ))}
                                </Actions>
                                <Input
                                    id={q.id + key}
                                    required
                                    value={answers[key] || ''}
                                    placeholder="Your answer"
                                    onChange={(e) => setAnswers({ ...answers, [key]: e.target.value })}
                                />
                            </>
                        )}
                    </div>
                );
            })}
            {!q.answer && (
                <Button type="submit" tone="primary" disabled={pending}>
                    Send answer
                </Button>
            )}
            {error && <FieldError>{error}</FieldError>}
        </form>
    );
}
export function Working({ id, close, tick, refresh, dictation }: any) {
    const [body, setBody] = useDraft('run:' + id);
    const [run, setRun] = useState<any>(null),
        [error, setError] = useState(''),
        [busy, setBusy] = useState(false);
    async function load() {
        try {
            setRun(await api('run.show', { run: id }));
        } catch (e: any) {
            setError(e.message);
        }
    }
    useEffect(() => {
        let alive = true;
        async function get() {
            try {
                const r = await api('run.show', { run: id });
                if (alive) setRun(r);
            } catch (e: any) {
                if (alive) setError(e.message);
            }
        }
        get();
        const t = setInterval(get, 900);
        return () => {
            alive = false;
            clearInterval(t);
        };
    }, [id]);
    if (!run)
        return (
            <Panel className="working">
                <PanelHeader>
                    Agent activity
                    <IconButton title="Close activity" onClick={close}>
                        <PanelRightClose />
                    </IconButton>
                </PanelHeader>
                <PanelBody>
                    {error ? <FieldError>{error}</FieldError> : <p className="text-muted">Connecting…</p>}
                </PanelBody>
            </Panel>
        );
    const active = ['working', 'queued', 'interrupted', 'stopping', 'continuing'].includes(run.status);
    return (
        <Panel className="working">
            <PanelHeader>
                <Avatar small agent name={run.name} />
                <b>{run.name}</b>
                <span className="flex min-w-0 items-center gap-1.5 truncate text-xs font-normal text-muted">
                    <i
                        className={`size-1.5 shrink-0 rounded-full ${active ? 'animate-pulse bg-green-mark motion-reduce:animate-none' : 'bg-muted'}`}
                    />
                    {run.status} · {run.model}
                </span>
                <IconButton title="Close activity" onClick={close}>
                    <PanelRightClose />
                </IconButton>
            </PanelHeader>
            <PanelBody>
                {run.partial && <Body text={run.partial} />}
                {run.activity
                    ?.filter((m: any) => m.source !== 'agent')
                    .map((m: any) => (
                        <div key={m.id} className="my-3 border-l-2 border-control ps-3">
                            <strong>{m.author}</strong>
                            <Body text={m.body} />
                        </div>
                    ))}{' '}
                {run.error && <FieldError>{run.error}</FieldError>}
                {run.questions.map((q: any) => (
                    <Questions key={q.id} q={q} run={id} changed={load} />
                ))}
            </PanelBody>
            {active && (
                <ChatComposer
                    dictation={dictation ? 'run:' + id : undefined}
                    placeholder={'Steer @' + run.name + '…'}
                    value={body}
                    change={setBody}
                    disabled={!body.trim() || busy}
                    send={async () => {
                        setBusy(true);
                        try {
                            await api('run.steer', { run: id, body });
                            setBody('');
                            refresh();
                        } catch (e: any) {
                            setError(e.message);
                        } finally {
                            setBusy(false);
                        }
                    }}
                    options={
                        <Button
                            onClick={async () => {
                                try {
                                    await api('run.stop', { run: id });
                                    load();
                                } catch (e: any) {
                                    setError(e.message);
                                }
                            }}
                        >
                            <OctagonPause />
                            Stop
                        </Button>
                    }
                >
                    {error && <FieldError>{error}</FieldError>}
                </ChatComposer>
            )}
        </Panel>
    );
}

export function InlineWork({ run, writable }: any) {
    const [expanded, setExpanded] = useState(false),
        [detail, setDetail] = useState<any>(),
        [error, setError] = useState('');
    const active = ['working', 'queued', 'waiting', 'interrupted', 'continuing', 'stopping'].includes(
        run.status,
    );
    useEffect(() => {
        if (!active && !expanded && !run.has_questions) return;
        let live = true;
        const load = () =>
            api('run.show', { run: run.id })
                .then((r) => {
                    if (live) setDetail(r);
                })
                .catch((e) => {
                    if (live) setError(e.message);
                });
        load();
        const timer = active ? setInterval(load, 1000) : undefined;
        return () => {
            live = false;
            clearInterval(timer);
        };
    }, [run.id, active, expanded, run.has_questions]);
    const duration = Math.max(0, Math.round((Date.parse(run.updated) - Date.parse(run.started)) / 1000)) || 0;
    const open = active || expanded;
    return (
        <div className="text-[13px] text-muted">
            <button
                className="inline-flex min-h-7 items-center gap-1.5 rounded-md hover:text-ink pointer-coarse:min-h-11 [&>svg]:size-3.5"
                aria-expanded={open}
                onClick={() => setExpanded(!expanded)}
            >
                <Sparkles className={active ? 'animate-pulse text-accent motion-reduce:animate-none' : ''} />
                {active ? 'Thinking' : 'Thought for ' + duration + 's'}
                {!active && <ChevronRight className={expanded ? 'rotate-90' : ''} />}
            </button>
            {open && (
                <div className="mt-1 space-y-2 border-s-2 border-line ps-3 empty:hidden [&_div]:text-[13px]">
                    {detail?.activity
                        ?.filter((m: any) => (active ? m.source !== 'agent' : m.body !== detail?.final))
                        .map((m: any) => (
                            <Body key={m.id} text={m.body} />
                        ))}
                    {active && detail?.partial && <Body text={detail.partial} />}
                    {error && <FieldError>{error}</FieldError>}
                </div>
            )}
            {writable &&
                detail?.questions
                    ?.filter((q: any) => !q.answer)
                    .map((q: any) => (
                        <Questions
                            key={q.id}
                            q={q}
                            run={run.id}
                            changed={() => api('run.show', { run: run.id }).then(setDetail)}
                        />
                    ))}
        </div>
    );
}
