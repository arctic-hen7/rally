import { choice, type Form, options, required } from './forms';
import type { Data } from './api';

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

export function newPlaceForm(kind: Kind, all: Data, topic?: string): Form {
    const label = nouns[kind].place;
    const agent = choice('agent', 'Agent', options(all.agents.filter((a: any) => a.introduce)));
    const fields =
        kind === 'bot'
            ? [agent, required('title', 'Name')]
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
                  { key: 'description', label: 'Description', type: 'area' },
                  { key: 'private', label: 'Private', type: 'checkbox' },
              ];
    return {
        title: 'New ' + label,
        op: 'mission.create',
        fields,
        initial: { kind, private: kind !== 'mission', ...(topic ? { topic } : {}) },
        submit: 'Create ' + label,
    };
}

export const newTopicForm: Form = {
    title: 'New topic',
    op: 'topic.create',
    fields: [required('name', 'Topic name'), required('slug', 'Mission key prefix')],
    submit: 'Create topic',
};
