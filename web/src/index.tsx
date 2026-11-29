import './theme.css';
import { lazy, Suspense, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from './app';

const Feedback = import.meta.env.DEV
    ? lazy(() => import('agentation').then(({ Agentation }) => ({ default: Agentation })))
    : null;

function DevelopmentApp() {
    const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
    return (
        <>
            <App onDialog={setDialog} />
            <Suspense fallback={null}>
                <Feedback
                    appName="Rally"
                    className="in-[body:has([data-composer])]:bottom-[max(70px,calc(56px+env(safe-area-inset-bottom)))]"
                    useHashLocation
                    portalContainer={dialog}
                    enableKeyboardShortcuts={false}
                />
            </Suspense>
        </>
    );
}

createRoot(document.getElementById('root')!).render(import.meta.env.DEV ? <DevelopmentApp /> : <App />);
