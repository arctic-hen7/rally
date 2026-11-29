import { useEffect, useRef, useState } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, drawSelection, highlightActiveLine } from '@codemirror/view';
import { history, historyKeymap, defaultKeymap } from '@codemirror/commands';
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { markdown } from '@codemirror/lang-markdown';
import { Bold, Code2, Eye, List, PenLine } from 'lucide-react';
import { IconButton, Button } from './components/controls';
import { Body } from './components/markdown';

const editorTheme = EditorView.theme(
    {
        '&': { backgroundColor: 'var(--color-sidebar)', color: 'var(--color-ink)', minHeight: '16rem' },
        '&.cm-focused': { outline: 'none' },
        '.cm-scroller': {
            maxHeight: '60dvh',
            fontFamily: 'var(--font-mono)',
            fontSize: '0.875rem',
            lineHeight: '1.65',
        },
        '.cm-content': { padding: '0.75rem 0', caretColor: 'var(--color-ink)' },
        '.cm-cursor': { borderLeftColor: 'var(--color-ink)' },
        '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--color-muted)', border: 'none' },
        '.cm-activeLine': { backgroundColor: 'var(--color-surface)' },
        '@media (pointer: coarse)': { '.cm-scroller': { fontSize: '1rem' } },
    },
    { dark: true },
);

export default function MarkdownField({
    value,
    change,
    label,
}: {
    value: string;
    change: (v: string) => void;
    label: string;
}) {
    const mount = useRef<HTMLDivElement>(null);
    const editor = useRef<EditorView | null>(null);
    const latest = useRef(change);
    latest.current = change;
    const [preview, setPreview] = useState(false);
    useEffect(() => {
        if (!mount.current) return;
        const view = new EditorView({
            parent: mount.current,
            state: EditorState.create({
                doc: value,
                extensions: [
                    editorTheme,
                    markdown(),
                    history(),
                    lineNumbers(),
                    drawSelection(),
                    highlightActiveLine(),
                    syntaxHighlighting(defaultHighlightStyle),
                    EditorView.lineWrapping,
                    EditorView.contentAttributes.of({
                        'aria-label': label,
                        'aria-multiline': 'true',
                        role: 'textbox',
                    }),
                    keymap.of([...defaultKeymap, ...historyKeymap]),
                    EditorView.updateListener.of((u) => {
                        if (u.docChanged) latest.current(u.state.doc.toString());
                    }),
                ],
            }),
        });
        editor.current = view;
        return () => {
            view.destroy();
            editor.current = null;
        };
    }, []);
    function format(prefix: string, suffix: string, fallback: string) {
        const view = editor.current;
        if (!view) return;
        const { from, to } = view.state.selection.main;
        const content = view.state.sliceDoc(from, to) || fallback;
        view.dispatch({
            changes: { from, to, insert: prefix + content + suffix },
            selection: { anchor: from + prefix.length, head: from + prefix.length + content.length },
        });
        view.focus();
    }
    return (
        <div className="min-w-0 overflow-hidden rounded-panel border border-control bg-sidebar focus-within:border-accent">
            <div className="flex flex-wrap items-center gap-1 border-b border-line bg-surface p-1.5">
                <Button tone="quiet" type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>
                    <PenLine />
                    Write
                </Button>
                <Button tone="quiet" type="button" aria-pressed={preview} onClick={() => setPreview(true)}>
                    <Eye />
                    Preview
                </Button>
                <span className="flex-1" />
                {!preview && (
                    <>
                        <IconButton title="Bold" onClick={() => format('**', '**', 'text')}>
                            <Bold />
                        </IconButton>
                        <IconButton title="Inline code" onClick={() => format('`', '`', 'code')}>
                            <Code2 />
                        </IconButton>
                        <IconButton title="List item" onClick={() => format('- ', '', 'item')}>
                            <List />
                        </IconButton>
                    </>
                )}
            </div>
            <div ref={mount} hidden={preview} />
            {preview && (
                <div className="min-h-64 p-4">
                    <Body text={value} />
                </div>
            )}
        </div>
    );
}
