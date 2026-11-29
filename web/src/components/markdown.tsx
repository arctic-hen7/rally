import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const elements: Components = {
    a: ({ node, href, ...props }) => (
        <a
            {...props}
            href={href}
            className="text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent"
            rel="noreferrer"
            target={href?.startsWith('#') ? undefined : '_blank'}
        />
    ),
    h1: ({ children }) => <h1 className="mt-5 text-xl first:mt-0">{children}</h1>,
    h2: ({ children }) => <h2 className="mt-4 text-lg first:mt-0">{children}</h2>,
    h3: ({ children }) => <h3 className="mt-3 text-base first:mt-0">{children}</h3>,
    ul: ({ children }) => <ul className="list-disc space-y-1 ps-5">{children}</ul>,
    ol: ({ children, start }) => (
        <ol start={start} className="list-decimal space-y-1 ps-5">
            {children}
        </ol>
    ),
    blockquote: ({ children }) => (
        <blockquote className="border-s-2 border-control ps-3 text-muted">{children}</blockquote>
    ),
    pre: ({ children }) => (
        <pre className="rounded-panel border border-line whitespace-pre [&>code]:bg-transparent [&>code]:p-0">
            {children}
        </pre>
    ),
    code: ({ children, className = '' }) => (
        <code className={`rounded bg-elevated px-1 py-0.5 text-[0.92em] ${className}`}>{children}</code>
    ),
    table: ({ children }) => (
        <div className="overflow-x-auto">
            <table className="border-collapse text-start text-sm [&_td]:border [&_td]:border-line [&_td]:p-2 [&_th]:border [&_th]:border-line [&_th]:bg-surface [&_th]:p-2">
                {children}
            </table>
        </div>
    ),
    hr: () => <hr className="border-line" />,
};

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
        <div className="min-w-0 space-y-2.5 text-[15px] leading-relaxed wrap-anywhere text-secondary">
            <Markdown remarkPlugins={[remarkGfm, linkedReferences]} components={elements}>
                {text}
            </Markdown>
        </div>
    );
}
