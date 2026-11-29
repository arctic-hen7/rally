import { FieldError, Panel, PanelBody, PanelHeader } from './components/layout';
import { useEffect, useState } from 'react';
import { ArrowUp, CircleHelp, OctagonPause, PanelRightClose, Radio, X } from 'lucide-react';
import { api } from './api';
import { IconButton, Actions, Button, Input, FieldLabel } from './components/controls';
import { Body } from './components/markdown';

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
export function Working({ id, close, tick, refresh }: any) {
    const [run, setRun] = useState<any>(null),
        [body, setBody] = useState(''),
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
            <Panel>
                <PanelHeader>
                    Agent activity
                    <IconButton title="Close" onClick={close}>
                        <X />
                    </IconButton>
                </PanelHeader>
                <p>{error || 'Connecting…'}</p>
            </Panel>
        );
    const active = ['working', 'queued', 'interrupted', 'stopping', 'continuing'].includes(run.status);
    return (
        <Panel className="working">
            <PanelHeader>
                <Radio size={16} />
                <b>Agent activity</b>
                <IconButton title="Close activity" onClick={close}>
                    <PanelRightClose />
                </IconButton>
            </PanelHeader>
            <PanelBody>
                <h2>@{run.name}</h2>
                <div className="my-2 flex flex-wrap items-center gap-2 text-xs text-muted">
                    <i className={`size-2 rounded-full ${active ? 'bg-green-mark' : 'bg-muted'}`} />
                    {run.status} <span>· {run.model}</span>
                </div>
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
                <form
                    data-composer=""
                    className="m-3 grid gap-2 rounded-panel border border-control bg-elevated p-2 focus-within:border-muted [&>div]:flex [&>div]:items-center [&>div]:justify-between"
                    onSubmit={async (e) => {
                        e.preventDefault();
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
                >
                    {error && <FieldError>{error}</FieldError>}
                    <textarea
                        className="block min-h-12 w-full resize-none bg-transparent px-3 py-2 text-[15px] leading-relaxed text-ink outline-none! placeholder:text-muted pointer-coarse:text-base [@media(max-height:480px)]:h-10 [@media(max-height:480px)]:min-h-10"
                        placeholder={'Steer @' + run.name + '…'}
                        required
                        value={body}
                        onChange={(e) => setBody(e.target.value)}
                    />
                    <div>
                        <Button
                            type="button"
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
                        <Button type="submit" tone="primary" disabled={!body.trim() || busy}>
                            <ArrowUp />
                            Steer
                        </Button>
                    </div>
                </form>
            )}
        </Panel>
    );
}
