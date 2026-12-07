import { useEffect, useRef } from 'react';
import { GitBranch, Plus, X } from 'lucide-react';
import { Actions, Button, FieldLabel, IconButton, Input } from './components/controls';
import { FieldGroup } from './components/layout';
import { GitAccess } from './git-connections';

export type Checkout = {
    name: string;
    remote: string;
    branch: string;
    connection?: string;
    confirm?: boolean;
    needs_connection?: boolean;
};

// The directory a remote checks out to by default, as `git clone` would name it
export function checkoutName(remote: string) {
    const path = remote
        .trim()
        .replace(/^[a-z][a-z\d+.-]*:\/\/[^/]*/i, '')
        .replace(/^[^/:]+:/, '');
    return (path.split('/').filter(Boolean).pop() ?? '')
        .replace(/\.git$/i, '')
        .replace(/[^\w.-]+/g, '-')
        .replace(/\.{2,}/g, '.')
        .replace(/^[^a-z\d]+/i, '')
        .slice(0, 80);
}

// One repository in a scope. Its directory follows the remote until someone
// names it, and may not repeat another directory in the same scope.
export function CheckoutFields({
    repo,
    taken,
    share,
    keep,
    change,
}: {
    repo: Checkout;
    taken: string[];
    share?: boolean;
    keep?: boolean;
    change: (repo: Checkout) => void;
}) {
    const directory = useRef<HTMLInputElement>(null);
    const clash = !!repo.name && taken.includes(repo.name);
    useEffect(() => {
        directory.current?.setCustomValidity(
            clash ? 'Choose a directory no other repository here uses.' : '',
        );
    }, [clash]);
    const following = !repo.name || repo.name === checkoutName(repo.remote);
    return (
        <>
            <FieldLabel>
                Git remote
                <Input
                    required
                    placeholder="https://git.example.org/team/scripts.git"
                    value={repo.remote}
                    onChange={(e) =>
                        change({
                            ...repo,
                            remote: e.target.value,
                            name: following ? checkoutName(e.target.value) : repo.name,
                            connection: undefined,
                            confirm: false,
                        })
                    }
                />
            </FieldLabel>
            <GitAccess
                remote={repo.remote}
                connection={repo.connection}
                confirmed={repo.confirm}
                pending={repo.needs_connection}
                share={share}
                keep={keep}
                change={(connection, confirm) =>
                    change({ ...repo, connection, confirm, needs_connection: false })
                }
            />
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-3">
                <FieldLabel>
                    Checkout directory
                    <Input
                        ref={directory}
                        required
                        aria-invalid={clash || undefined}
                        placeholder="scripts"
                        value={repo.name}
                        onChange={(e) => change({ ...repo, name: e.target.value })}
                    />
                    {clash && (
                        <small className="text-danger" role="alert">
                            Another repository here already uses this directory.
                        </small>
                    )}
                </FieldLabel>
                <FieldLabel>
                    Branch
                    <Input
                        required
                        value={repo.branch}
                        onChange={(e) => change({ ...repo, branch: e.target.value })}
                    />
                </FieldLabel>
            </div>
        </>
    );
}

export function RepositoryEditor({
    title,
    value,
    taken = [],
    share,
    change,
}: {
    title: string;
    value: Checkout[];
    taken?: string[];
    share?: boolean;
    change: (v: Checkout[]) => void;
}) {
    return (
        <section className="grid min-w-0 gap-3">
            <h3>{title}</h3>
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
                    <CheckoutFields
                        repo={repo}
                        taken={[...taken, ...value.filter((_, i) => i !== index).map((r) => r.name)]}
                        share={share}
                        keep
                        change={(next) => change(value.map((r, i) => (i === index ? next : r)))}
                    />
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
