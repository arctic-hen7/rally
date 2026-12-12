import { choice, type Form, options, required } from './forms';
import type { Data } from './api';
import { skillsField } from './skills';

// A place is where conversations happen: a mission, a workspace of chats, or a
// long-running bot chat. Everything that varies by kind is described here.
export type Kind = 'mission' | 'workspace' | 'bot';
export type Place = { id: string; title: string; kind?: string; topic?: string | null; private?: boolean };

export const kindOf = (place: { kind?: string }) => (place.kind ?? 'mission') as Kind;

const nouns: Record<Kind, { place: string; conversation: string; details: string }> = {
    mission: { place: 'mission', conversation: 'thread', details: 'Mission details' },
    workspace: { place: 'workspace', conversation: 'chat', details: 'Workspace details' },
    bot: { place: 'bot chat', conversation: 'chat', details: 'Chat settings' },
};
export const nounsFor = (place: { kind?: string }) => nouns[kindOf(place)];

// The reference people type after `#`. Topic missions read as `DEV-12`.
export const placeKey = (id: string) => id.toUpperCase();

export function composerPlaceholder(place: Place, thread: { kind: string; title: string }, agent?: string) {
    switch (kindOf(place)) {
        case 'bot':
            return `Message ${place.title}…`;
        case 'workspace':
            return agent ? `Message @${agent}…` : `Message ${thread.title}…`;
        default:
            return `Message ${thread.kind === 'main' ? placeKey(place.id) : thread.title}…`;
    }
}

const intros: Record<Kind, string> = {
    mission: 'A mission holds the threads, repositories and agents for one piece of work.',
    workspace:
        'A workspace collects chats with one agent. It starts private; share it to let others browse and fork chats.',
    bot: 'A private, ongoing conversation with one agent. It remembers what you discussed, can search its history and can schedule routines for you.',
};

// The bot chat you already have with an agent, if any; there is one per agent
export const botFor = (all: Data, agent: string) =>
    all.missions.find((m: any) => kindOf(m) === 'bot' && m.agent === agent);

export function newPlaceForm(kind: Kind, all: Data, initial: Data = {}): Form {
    const label = nouns[kind].place;
    const introducible = all.agents.filter((a: any) => a.introduce && !(kind === 'bot' && botFor(all, a.id)));
    const agent = choice('agent', 'Agent', options(introducible));
    const fields =
        kind === 'bot'
            ? [
                  agent,
                  { ...required('title', 'Name'), placeholder: 'What you call this chat, such as Assistant' },
              ]
            : [
                  required('title', 'Title'),
                  ...(kind === 'workspace' ? [agent] : []),
                  ...(kind === 'mission' && all.topics.length
                      ? [
                            {
                                key: 'topic',
                                label: 'Topic',
                                options: [{ value: '', label: 'No topic' }, ...options(all.topics, 'slug')],
                            },
                        ]
                      : []),
                  { key: 'repos', label: 'Repositories', type: 'repositories' },
                  skillsField(all.skills),
                  { key: 'description', label: 'Description', type: 'area' },
                  { key: 'private', label: 'Private', type: 'checkbox' },
              ];
    return {
        title: 'New ' + label,
        intro: intros[kind],
        op: 'mission.create',
        fields,
        initial: { kind, private: kind !== 'mission', ...initial },
        submit: 'Create ' + label,
    };
}
