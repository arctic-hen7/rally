import { Check, Inbox } from 'lucide-react';
import { Button } from './components/controls';
import { Collection, EmptyState, Page, TopBar } from './components/layout';
import { When } from './components/time';
import { kindOf, type Place } from './place';
import { anyThreadPath, threadPath, withFocus } from './route';

type Notification = {
    id: number;
    thread: string;
    run?: string;
    mission: string;
    title: string;
    summary: string;
    created: string;
    seen: boolean;
};

export function InboxPage({
    inbox,
    places,
    read,
    nav,
}: {
    inbox: Notification[];
    places: Place[];
    read: (id?: number) => void;
    nav: (address: string) => void;
}) {
    return (
        <>
            <TopBar
                actions={
                    inbox.some((n) => !n.seen) && (
                        <Button tone="quiet" onClick={() => read()}>
                            <Check />
                            Mark all read
                        </Button>
                    )
                }
            >
                <h1>Inbox</h1>
            </TopBar>
            <Page narrow>
                {inbox.length > 0 && (
                    <Collection>
                        {!inbox.length && (
                            <EmptyState icon={<Inbox />} title="You’re all caught up">
                                <p>Mentions, agent questions and results appear here.</p>
                            </EmptyState>
                        )}
                        {inbox.map((n) => {
                            const place = places.find((p) => p.id === n.mission);
                            const where =
                                !place || kindOf(place) === 'bot'
                                    ? (place?.title ?? n.title)
                                    : place.title + ' › ' + n.title;
                            return (
                                <button
                                    key={n.id}
                                    data-unread={!n.seen}
                                    className="group grid w-full grid-cols-[.5rem_minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-0.5 px-4 py-3 text-left hover:bg-hover/40"
                                    onClick={() => {
                                        read(n.id);
                                        nav(
                                            withFocus(
                                                place
                                                    ? threadPath(place, { id: n.thread })
                                                    : anyThreadPath(n.thread),
                                                { run: n.run },
                                            ),
                                        );
                                    }}
                                >
                                    <i
                                        aria-label={n.seen ? undefined : 'Unread'}
                                        className="size-2 self-center rounded-full group-data-[unread=true]:bg-accent"
                                    />
                                    <span className="truncate text-sm text-secondary group-data-[unread=true]:font-medium group-data-[unread=true]:text-ink">
                                        {n.summary}
                                    </span>
                                    <When date={n.created} />
                                    <small className="col-start-2 col-end-4 truncate">{where}</small>
                                </button>
                            );
                        })}
                    </Collection>
                )}
            </Page>
        </>
    );
}
