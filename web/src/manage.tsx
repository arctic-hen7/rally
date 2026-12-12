import { TransportLabel } from './git-routing';
import { ResourceAccess } from './access';
import { Webhooks } from './triggers';
import { useEffect, useState } from 'react';
import { Bot, ChevronRight, GitBranch, Library, MessageCircle, Play, Plus, Webhook, X } from 'lucide-react';
import { api } from './api';
import { choice, options, required } from './forms';
import { IconButton, Actions, Button, RowButton, buttonClasses } from './components/controls';
import {
    FieldError,
    Collection,
    Notice,
    Section,
    Page,
    Panel,
    PanelBody,
    PanelHeader,
    TopBar,
} from './components/layout';
import { Body } from './components/markdown';
import { Avatar } from './components/identity';
import { botFor, newPlaceForm } from './place';
import { placePath } from './route';
import { effortAfter, type Model } from './models';
import { attachedSkills, skillsField, SkillsSection, type Skill } from './skills';

// Agents are most often used by talking to them, so link straight to that
function BotChatLink({ agent, data, edit }: any) {
    const bot = botFor(data, agent.id);
    return bot ? (
        <a className={`${buttonClasses('primary')} justify-self-start`} href={placePath(bot)}>
            <MessageCircle />
            Open bot chat
        </a>
    ) : (
        <Button
            tone="primary"
            className="justify-self-start"
            onClick={() => edit(newPlaceForm('bot', data, { agent: agent.id, title: agent.name }))}
        >
            <MessageCircle />
            Start a bot chat
        </Button>
    );
}

const skillFields = [
    required('name', 'Skill name'),
    required('description', 'Description'),
    required('body', 'Instructions', 'markdown'),
];
const roleFields = (models: Model[], skills: Skill[], attached?: Skill[]) => [
    required('name', 'Agent handle'),
    { key: 'model', label: 'Model', type: 'model', models },
    { key: 'instructions', label: 'Agent instructions', type: 'area' },
    skillsField(skills, attached),
];
export const routineFields = [
    required('name', 'Routine name'),
    required('command', 'Shell command', 'area'),
    { key: 'directory', label: 'Working directory', placeholder: '.' },
    { key: 'triggers', label: 'Triggers', type: 'triggers' },
    { key: 'repos', label: 'Workspace repositories', type: 'repositories' },
    { key: 'folders', label: 'Folders', type: 'folders' },
];
export function Manage({ page, data, edit, act, user, revision, refresh }: any) {
    const [selected, setSelected] = useState(''),
        [details, setDetails] = useState<any>(null),
        [error, setError] = useState('');
    const rows =
        page === 'Agents'
            ? data.agents
            : page === 'Skills'
              ? data.skills
              : page === 'Routines'
                ? data.routines
                : data.groups;
    useEffect(() => {
        setSelected('');
        setDetails(null);
    }, [page]);
    useEffect(() => {
        let current = true;
        if (selected) {
            const resource = { Agents: 'agent', Skills: 'skill', Routines: 'routine' }[page];
            if (resource)
                api(resource + '.show', { [resource]: selected })
                    .then((r) => {
                        if (current) setDetails(r);
                    })
                    .catch((e) => setError(e.message));
        }
        return () => {
            current = false;
        };
    }, [page, selected, revision]);
    const preferred = (data.models.find((m: Model) => m.default) ?? data.models[0])?.id ?? '';
    const manager = details && (details.creator === user.id || user.owner || user.admin);
    const agentSkills = page === 'Agents' && details && (
        <SkillsSection
            attached={details.skills}
            all={data.skills}
            op="agent.update"
            target={{ agent: details.id }}
            edit={manager ? edit : undefined}
        />
    );
    const add = () => {
        if (page === 'Agents')
            edit({
                title: 'New agent',
                op: 'agent.create',
                fields: [
                    ...roleFields(data.models, data.skills),
                    { key: 'private', label: 'Make this agent private', type: 'checkbox' },
                ],
                initial: { model: preferred, effort: effortAfter(data.models, preferred, 'medium') },
                submit: 'Create agent',
            });
        if (page === 'Skills')
            edit({
                title: 'New skill',
                op: 'skill.create',
                fields: [
                    ...skillFields,
                    { key: 'private', label: 'Make this skill private', type: 'checkbox' },
                ],
                submit: 'Create skill',
            });
        if (page === 'Routines')
            edit({
                title: 'New routine',
                op: 'routine.create',
                fields: routineFields,
                submit: 'Create routine',
            });
    };
    const icon = page === 'Agents' ? <Bot /> : page === 'Skills' ? <Library /> : <Webhook />;
    return (
        <>
            <TopBar
                actions={
                    <>
                        {page === 'Skills' && (
                            <Button
                                onClick={() =>
                                    edit({
                                        title: 'Import skill from Git',
                                        op: 'skill.import',
                                        fields: [
                                            required('name', 'Skill name'),
                                            required('remote', 'Git remote'),
                                            {
                                                key: 'connection',
                                                label: 'Git connection',
                                                type: 'git-access',
                                            },
                                            { key: 'ref', label: 'Branch or ref' },
                                            { key: 'path', label: 'Skill directory' },
                                            {
                                                key: 'private',
                                                type: 'checkbox',
                                                label: 'Make this skill private',
                                            },
                                        ],
                                    })
                                }
                            >
                                <GitBranch />
                                Import
                            </Button>
                        )}
                        <Button tone="primary" onClick={add}>
                            <Plus />
                            <span>
                                {page === 'Agents'
                                    ? 'New agent'
                                    : page === 'Skills'
                                      ? 'New skill'
                                      : 'New routine'}
                            </span>
                        </Button>
                    </>
                }
            >
                <h1>{page}</h1>
            </TopBar>
            <div className="flex min-h-0 min-w-0 flex-1">
                <Page>
                    <Collection
                        title={page === 'Routines' && 'Routines'}
                        empty={
                            <>
                                No {page.toLowerCase()} yet.
                                <Button tone="quiet" className="-my-1" onClick={add}>
                                    <Plus />
                                    Create{' '}
                                    {page === 'Agents'
                                        ? 'an agent'
                                        : page === 'Skills'
                                          ? 'a skill'
                                          : 'a routine'}
                                </Button>
                            </>
                        }
                    >
                        {rows.map((r: any) => (
                            <RowButton
                                key={r.id}
                                aria-current={selected === r.id ? 'true' : undefined}
                                className="resource-row rounded-none px-4 py-3"
                                onClick={() => setSelected(r.id)}
                            >
                                {page === 'Agents' ? (
                                    <Avatar agent name={r.name} />
                                ) : (
                                    <span className="grid size-8 shrink-0 place-items-center rounded-[9px] bg-selection text-accent [&>svg]:size-4">
                                        {icon}
                                    </span>
                                )}
                                <span className="grid min-w-0 gap-0.5">
                                    <b>{r.name}</b>
                                    <small>
                                        {r.model ||
                                            r.description ||
                                            r.remote ||
                                            r.cron ||
                                            (page === 'Skills'
                                                ? 'Workspace skill'
                                                : r.enabled
                                                  ? 'Enabled'
                                                  : 'Disabled')}
                                    </small>
                                </span>
                                <ChevronRight className="ms-auto text-muted" />
                            </RowButton>
                        ))}
                    </Collection>
                    {page === 'Routines' && <Webhooks edit={edit} revision={revision} act={act} />}
                </Page>
                {selected && details?.id === selected && (
                    <Panel>
                        <PanelHeader>
                            {page === 'Agents' ? <Avatar small agent name={details.name} /> : icon}
                            <b>{details.name}</b>
                            <IconButton title="Close details" onClick={() => setSelected('')}>
                                <X />
                            </IconButton>
                        </PanelHeader>
                        <PanelBody>
                            {page === 'Agents' ? (
                                <>
                                    <Section title="Defaults">
                                        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 [&>dd]:font-mono [&>dd]:text-ink">
                                            <dt>Model</dt>
                                            <dd>{details.model}</dd>
                                            <dt>Reasoning effort</dt>
                                            <dd>{details.effort}</dd>
                                        </dl>
                                        {data.agents.find((a: any) => a.id === selected)?.introduce && (
                                            <BotChatLink agent={details} data={data} edit={edit} />
                                        )}
                                    </Section>
                                    <Section title="Agent instructions">
                                        <Body text={details.instructions} />
                                    </Section>
                                    {manager && (
                                        <Button
                                            onClick={() =>
                                                edit({
                                                    title: 'Edit agent',
                                                    op: 'agent.update',
                                                    initial: {
                                                        ...details,
                                                        ...attachedSkills(details.skills),
                                                        agent: selected,
                                                    },
                                                    fields: roleFields(
                                                        data.models,
                                                        data.skills,
                                                        details.skills,
                                                    ).slice(1),
                                                })
                                            }
                                        >
                                            Edit agent
                                        </Button>
                                    )}
                                </>
                            ) : page === 'Skills' ? (
                                <>
                                    <Section title="Skill">
                                        <p>{details.description}</p>
                                        {details.warning && <Notice tone="warning">{details.warning}</Notice>}
                                        <Body text={details.body} />
                                    </Section>
                                    {details.remote ? (
                                        <section className="grid gap-2 text-sm text-muted">
                                            {details.remote} <TransportLabel url={details.upstream} />
                                            <br />
                                            {details.revision?.slice(0, 12)}
                                            {details.last_fetch && (
                                                <p>
                                                    Last synced{' '}
                                                    {new Date(details.last_fetch).toLocaleString()}
                                                </p>
                                            )}
                                            {details.sync_error && (
                                                <p role="status">
                                                    {details.git_paused && 'Sync paused. '}
                                                    {details.sync_error}
                                                </p>
                                            )}
                                            {(details.creator === user.id || user.owner || user.admin) && (
                                                <Button
                                                    onClick={() =>
                                                        edit({
                                                            title: 'Reconnect Git skill',
                                                            op: 'skill.reconnect',
                                                            initial: {
                                                                skill: details.id,
                                                                remote: details.remote,
                                                            },
                                                            fields: [
                                                                {
                                                                    key: 'connection',
                                                                    label: 'Git connection',
                                                                    type: 'git-access',
                                                                },
                                                            ],
                                                        })
                                                    }
                                                >
                                                    Reconnect Git source
                                                </Button>
                                            )}
                                        </section>
                                    ) : (
                                        <Button
                                            onClick={() =>
                                                edit({
                                                    title: 'Edit skill',
                                                    op: 'skill.edit',
                                                    initial: {
                                                        skill: selected,
                                                        name: details.name,
                                                        description: details.description,
                                                        body: details.body,
                                                    },
                                                    fields: skillFields,
                                                })
                                            }
                                        >
                                            Edit skill
                                        </Button>
                                    )}
                                    <Button
                                        onClick={() =>
                                            edit({
                                                title: 'Attach skill',
                                                op: 'skill.attach',
                                                initial: { skill: selected },
                                                fields: [
                                                    choice(
                                                        'target',
                                                        'Agent or mission',
                                                        options([...data.agents, ...data.missions]),
                                                    ),
                                                    ...(details.private
                                                        ? [
                                                              {
                                                                  key: 'confirm',
                                                                  type: 'checkbox',
                                                                  required: true,
                                                                  label: 'I understand that everyone who can use this target can use this private skill and its secrets. For an organisation-wide agent this includes the entire organisation.',
                                                              },
                                                          ]
                                                        : []),
                                                ],
                                            })
                                        }
                                    >
                                        Attach to agent or mission
                                    </Button>
                                </>
                            ) : (
                                <>
                                    <Section title="Command">
                                        <pre>{details.command}</pre>
                                        <small>
                                            {details.triggers?.length} triggers ·{' '}
                                            {details.enabled ? 'Enabled' : 'Disabled'}
                                        </small>
                                    </Section>
                                    <Actions>
                                        <Button onClick={() => act('routine.trigger', { routine: selected })}>
                                            <Play />
                                            Run now
                                        </Button>
                                        <Button
                                            onClick={() =>
                                                act('routine.' + (details.enabled ? 'disable' : 'enable'), {
                                                    routine: selected,
                                                })
                                            }
                                        >
                                            {details.enabled ? 'Disable' : 'Enable'}
                                        </Button>
                                        <Button
                                            onClick={() =>
                                                edit({
                                                    title: 'Edit routine',
                                                    op: 'routine.update',
                                                    initial: {
                                                        ...details,
                                                        routine: selected,
                                                    },
                                                    fields: routineFields,
                                                })
                                            }
                                        >
                                            Edit
                                        </Button>
                                    </Actions>
                                    {(user.admin || user.owner) && (
                                        <Button
                                            onClick={async () => {
                                                try {
                                                    const { hooks } = await api('routine.transfer-preview', {
                                                        routine: selected,
                                                    });
                                                    edit({
                                                        title: 'Transfer routine',
                                                        op: 'routine.transfer',
                                                        initial: { routine: selected, confirm: false },
                                                        fields: [
                                                            choice(
                                                                'person',
                                                                'New owner',
                                                                options(
                                                                    data.people.filter(
                                                                        (p: any) => p.id !== user.id,
                                                                    ),
                                                                ),
                                                            ),
                                                            ...(hooks.length
                                                                ? [
                                                                      {
                                                                          key: 'handover',
                                                                          type: 'checkbox',
                                                                          label:
                                                                              'Transfer exclusive webhooks with this routine: ' +
                                                                              (hooks
                                                                                  .filter(
                                                                                      (h: any) => h.exclusive,
                                                                                  )
                                                                                  .map((h: any) => h.name)
                                                                                  .join(', ') || 'none'),
                                                                      },
                                                                      {
                                                                          key: 'confirm',
                                                                          type: 'checkbox',
                                                                          required: true,
                                                                          label:
                                                                              'Disconnect webhooks that are not transferred: ' +
                                                                              hooks
                                                                                  .map((h: any) => h.name)
                                                                                  .join(', '),
                                                                      },
                                                                  ]
                                                                : []),
                                                        ],
                                                        submit: details.repos?.some((r: any) => r.connection)
                                                            ? 'Transfer and pause Git access'
                                                            : 'Transfer ownership',
                                                    });
                                                } catch (e: any) {
                                                    setError(e.message);
                                                }
                                            }}
                                        >
                                            Transfer ownership
                                        </Button>
                                    )}
                                    {error && <FieldError>{error}</FieldError>}
                                    <Section title="Recent runs">
                                        {details.jobs.map((j: any) => (
                                            <details key={j.id}>
                                                <summary>
                                                    {j.status} · {new Date(j.created).toLocaleString()}
                                                </summary>
                                                <pre>{j.output}</pre>
                                            </details>
                                        ))}
                                    </Section>
                                </>
                            )}
                            {['Agents', 'Skills'].includes(page) &&
                                (manager ? (
                                    <ResourceAccess
                                        key={details.id}
                                        resource={details}
                                        kind={page === 'Skills' ? 'skill' : 'agent'}
                                        data={data}
                                        refresh={refresh}
                                    >
                                        {agentSkills}
                                    </ResourceAccess>
                                ) : (
                                    agentSkills
                                ))}
                        </PanelBody>
                    </Panel>
                )}
            </div>
        </>
    );
}
