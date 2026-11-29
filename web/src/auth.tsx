import { FieldError } from './components/layout';
import { Button, Input, FieldLabel, buttonClasses } from './components/controls';
import { useEffect, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { api, type Data } from './api';
import { Brand } from './components/identity';
import { FieldHelp } from './components/field-help';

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
        <main className="safe-x safe-top safe-bottom grid min-h-dvh place-items-center bg-sidebar py-8">
            <div className="w-full max-w-[25rem] rounded-3xl border border-line bg-canvas p-6 shadow-panel sm:p-8">
                <div className="mb-8 flex items-center gap-2.5 text-xl font-semibold tracking-tight">
                    <Brand /> Rally
                </div>
                <h1>{title}</h1>
                <form
                    className="mt-6 grid gap-4"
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
                        <FieldLabel>
                            Display name
                            <Input name="name" autoComplete="name" required autoFocus />
                        </FieldLabel>
                    )}
                    <FieldLabel>
                        Email
                        <Input
                            name="email"
                            type="email"
                            autoComplete="username"
                            autoFocus={mode === 'login'}
                            required
                        />
                    </FieldLabel>
                    <FieldLabel>
                        Password
                        <Input
                            name="password"
                            type="password"
                            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                            required
                            minLength={mode === 'login' ? 1 : 10}
                        />
                    </FieldLabel>
                    {mode === 'bootstrap' && (
                        <div className="grid gap-2">
                            <div className="relative flex items-center justify-between">
                                <FieldLabel htmlFor="bootstrap-secret">Server bootstrap secret</FieldLabel>
                                <FieldHelp
                                    id="bootstrap-secret-help"
                                    label="Where to find the server bootstrap secret"
                                >
                                    Enter the value of <code>RALLY_BOOTSTRAP_SECRET</code>, the environment
                                    variable set when your Rally server started.
                                </FieldHelp>
                            </div>
                            <Input
                                id="bootstrap-secret"
                                aria-describedby="bootstrap-secret-help"
                                name="code"
                                type="password"
                                required
                            />
                        </div>
                    )}
                    {mode === 'register' && (
                        <FieldLabel>
                            Invitation code
                            <Input name="code" type="password" required />
                        </FieldLabel>
                    )}
                    {error && <FieldError>{error}</FieldError>}
                    <Button type="submit" tone="primary" disabled={busy}>
                        {busy
                            ? 'Please wait…'
                            : mode === 'bootstrap'
                              ? 'Create admin account'
                              : mode === 'login'
                                ? 'Sign in'
                                : 'Create account'}
                        <ArrowUpRight />
                    </Button>
                </form>
                {status.oidc && (
                    <a className={buttonClasses() + ' mt-3 w-full'} href="/auth/oidc/start">
                        Continue with single sign-on
                    </a>
                )}
                {!status.setup && (
                    <Button
                        tone="quiet"
                        className="mt-2 w-full"
                        onClick={() => setMode(mode === 'login' ? 'register' : 'login')}
                    >
                        {mode === 'login' ? 'Use an invitation' : 'Back to sign in'}
                    </Button>
                )}
            </div>
        </main>
    );
}
