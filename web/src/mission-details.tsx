import { useState } from 'react';
import { GitBranch, Layers, PanelRightClose, PencilLine, Plus } from 'lucide-react';
import { TransportLabel } from './git-routing';
import { AgentAccess } from './chat-options';
import { SecretsPanel } from './access';
import { choice, options, required } from './forms';
import { Avatar } from './components/identity';
import { Actions, Button, IconButton } from './components/controls';
import { FieldError, Panel, PanelBody, PanelHeader, Section } from './components/layout';
import { kindOf, nounsFor } from './place';
import { MissionFolders } from './folders';

// Settings for the open mission, workspace or bot chat and its current conversation
export function MissionDetails({
    m,
    t,
    all,
    me,
    edit,
    act,
    overview,
    writable,
    members,
    agents,
    invite,
    setInvite,
    attach,
    takeOver,
    attachFolder,
    takeOverFolder,
    wip,
    close,
}: any) {
    const kind = kindOf(m);
    const nouns = nounsFor(m);
    const label = nouns.conversation;
    const [membershipNotice, setMembershipNotice] = useState('');
    const readOnlyRepos = m.read_only_repos || [];
    const resources = {
        mission: m.id,
        missions: all.missions,
        threads: m.threads.filter((x: any) => x.kind !== 'working'),
        agents: all.agents.filter((a: any) => a.creator === me.id || me.owner || me.admin),
        skills: all.skills.filter((s: any) => s.creator === me.id || me.owner || me.admin),
    };
    const agent = all.agents.find((a: any) => a.id === m.agent);
    const renameThread = () =>
        edit({
            title: 'Rename ' + label,
            op: 'thread.rename',
            initial: { thread: t.thread.id, title: t.thread.title },
            fields: [required('title', 'Title')],
        });
    const editPlace = () =>
        edit({
            title: 'Edit ' + nouns.place,
            op: 'mission.update',
            initial: { mission: m.id, title: m.title, description: m.description },
            fields: [
                required('title', kind === 'bot' ? 'Name' : 'Title'),
                ...(kind === 'bot' ? [] : [{ key: 'description', label: 'Description', type: 'area' }]),
            ],
        });
    const withdraw = (r: any) =>
        !r.needs_transfer &&
        me.id === r.contributor && (
            <Button onClick={() => act('repo.withdraw', { mission: m.id, name: r.name })}>
                Withdraw my access
            </Button>
        );
    return (
        <Panel>
            <PanelHeader>
                <Layers />
                <b>{nouns.details}</b>
                <IconButton title="Close details" onClick={close}>
                    <PanelRightClose />
                </IconButton>
            </PanelHeader>
            <PanelBody>
                {kind !== 'mission' && (
                    <Section
                        title={kind === 'bot' ? 'Bot' : 'Workspace'}
                        action={
                            <IconButton title={'Edit ' + nouns.place} onClick={editPlace}>
                                <PencilLine />
                            </IconButton>
                        }
                    >
                        <div className="flex items-center gap-3">
                            <Avatar agent name={kind === 'bot' ? m.title : agent?.name || m.title} />
                            <div className="grid min-w-0">
                                <b className="truncate text-ink">{m.title}</b>
                                {agent && (
                                    <small>
                                        @{agent.name} · {agent.model}
                                    </small>
                                )}
                            </div>
                        </div>
                        {m.description && <p>{m.description}</p>}
                        {!overview && writable && (kind === 'workspace' || t.thread.kind !== 'main') && (
                            <Button onClick={renameThread}>Rename this {label}</Button>
                        )}
                    </Section>
                )}
                <Section
                    title="Repositories"
                    action={
                        <IconButton
                            title="Add repository"
                            onClick={() =>
                                edit({
                                    title: 'Track a repository',
                                    op: 'repo.add',
                                    initial: { mission: m.id, remote: '', branch: 'main' },
                                    fields: [
                                        {
                                            key: 'repo',
                                            label: 'Repository',
                                            type: 'checkout',
                                            taken: m.repos.map((r: any) => r.name),
                                        },
                                    ],
                                })
                            }
                        >
                            <Plus />
                        </IconButton>
                    }
                >
                    {!m.repos.length && <p className="text-muted">No repositories attached.</p>}
                    {m.repos.map((r: any) => (
                        <div
                            className="grid min-w-0 gap-2 border-b border-line py-2 last:border-0 [&>strong]:flex [&>strong]:items-center [&>strong]:gap-2 [&_svg]:size-4"
                            key={r.name}
                        >
                            <strong>
                                <GitBranch />
                                {r.name}
                            </strong>
                            <small>
                                {r.recovery || r.branch} ·{' '}
                                {r.needs_transfer ? 'Needs transfer' : r.status.state || 'Preparing'}
                                {r.contributor_name && ' · Contributed by ' + r.contributor_name}{' '}
                                <TransportLabel url={r.upstream} />
                            </small>
                            {r.status.error && <FieldError>{r.status.error}</FieldError>}
                            <Actions>
                                <Button onClick={() => act('repo.sync', { mission: m.id })}>Refresh</Button>
                                <Button onClick={() => wip(r)}>Commit WIP</Button>
                                <Button disabled={r.needs_transfer} onClick={() => wip(r, true)}>
                                    WIP branch
                                </Button>
                                <Button
                                    disabled={r.needs_transfer || !r.connection}
                                    onClick={() => act('repo.push', { mission: m.id, name: r.name })}
                                >
                                    Push
                                </Button>
                                <Button onClick={() => takeOver(r)}>Take over</Button>
                                {withdraw(r)}
                                {r.recovery && !r.needs_transfer && (
                                    <Button
                                        onClick={() => act('repo.return', { mission: m.id, name: r.name })}
                                    >
                                        Return to {r.branch}
                                    </Button>
                                )}
                            </Actions>
                        </div>
                    ))}
                </Section>
                <Section
                    title="Read-only repositories"
                    action={
                        <IconButton title="Attach read-only repository" onClick={() => attach()}>
                            <Plus />
                        </IconButton>
                    }
                >
                    {!readOnlyRepos.length && (
                        <p className="text-muted">Dependencies agents can read but not change.</p>
                    )}
                    {readOnlyRepos.map((r: any) => (
                        <div
                            className="grid min-w-0 gap-2 border-b border-line py-2 last:border-0"
                            key={r.name}
                        >
                            <strong>{r.remote}</strong>
                            <small>
                                {r.needs_transfer ? 'Needs transfer' : 'Read-only'}
                                {r.contributor_name && ' · Contributed by ' + r.contributor_name}{' '}
                                <TransportLabel url={r.upstream} />
                            </small>
                            <Actions>
                                <Button onClick={() => takeOver(r)}>Take over</Button>
                                {withdraw(r)}
                                <Button onClick={() => act('repo.remove', { mission: m.id, name: r.name })}>
                                    Detach
                                </Button>
                            </Actions>
                        </div>
                    ))}
                </Section>
                <MissionFolders m={m} me={me} act={act} attach={attachFolder} takeOver={takeOverFolder} />
                {kind !== 'bot' && (
                    <Section
                        title="Members"
                        action={
                            <IconButton
                                title="Add member"
                                onClick={() =>
                                    m.private
                                        ? setInvite(all.people.find((p: any) => p.id !== me.id)?.id || '-')
                                        : edit({
                                              title: 'Grant ' + nouns.place + ' access',
                                              op: 'member.add',
                                              initial: { mission: m.id },
                                              fields: [
                                                  choice(
                                                      'principal',
                                                      'Person, group, or agent',
                                                      options([
                                                          ...all.people,
                                                          ...all.groups,
                                                          ...agents.filter((a: any) => a.introduce),
                                                      ]),
                                                  ),
                                                  {
                                                      key: 'confirm',
                                                      type: 'checkbox',
                                                      when: 'principal',
                                                      values: agents
                                                          .filter((a: any) => a.private)
                                                          .map((a: any) => a.id),
                                                      required: true,
                                                      label: `Give all ${nouns.place} members use of this private agent and any secrets the agent has`,
                                                  },
                                              ],
                                              submit: 'Grant access to history',
                                          })
                                }
                            >
                                <Plus />
                            </IconButton>
                        }
                    >
                        {invite && (
                            <div className="flex flex-wrap items-center gap-2">
                                <label className="flex items-center gap-2">
                                    Invite
                                    <select value={invite} onChange={(e) => setInvite(e.target.value)}>
                                        {[...all.people, ...all.groups]
                                            .filter((p) => p.id !== me.id)
                                            .map((p) => (
                                                <option key={p.id} value={p.id}>
                                                    {p.name}
                                                </option>
                                            ))}
                                    </select>
                                </label>
                                <Button onClick={close}>Review invitation</Button>
                            </div>
                        )}
                        {membershipNotice && <p role="status">{membershipNotice}</p>}
                        {members.map((p: any) => (
                            <div className="flex flex-wrap items-center gap-2 py-0.5 text-sm" key={p.id}>
                                <Avatar name={p.name} small agent={p.kind === 'agent'} />
                                <span className="text-ink">{p.name}</span>
                                <small className="me-auto">{p.kind}</small>
                                {p.kind !== 'agent' && !(m.private && p.id === m.creator) && (
                                    <Button
                                        tone="quiet"
                                        onClick={async () => {
                                            const result = await act('member.remove', {
                                                mission: m.id,
                                                principal: p.id,
                                            });
                                            if (result)
                                                setMembershipNotice(
                                                    p.name +
                                                        ' removed.' +
                                                        (result.remaining?.length
                                                            ? ' Access continues through ' +
                                                              result.remaining.join(', ') +
                                                              '.'
                                                            : '') +
                                                        (result.retained?.length
                                                            ? ' Other grants keep access for ' +
                                                              result.retained
                                                                  .map((x: any) => x.name)
                                                                  .join(', ') +
                                                              '.'
                                                            : ''),
                                                );
                                        }}
                                    >
                                        Remove
                                    </Button>
                                )}
                            </div>
                        ))}
                        {m.creator === me.id && (
                            <Button
                                onClick={() => act('mission.update', { mission: m.id, private: !m.private })}
                            >
                                {m.private ? 'Make non-private' : 'Make private'}
                            </Button>
                        )}
                    </Section>
                )}
                {(overview || writable) && (
                    <AgentAccess
                        key={overview ? m.id : t.thread.id}
                        origin={overview ? m.id : t.thread.id}
                        {...resources}
                        label={overview ? 'workspace' : label}
                    />
                )}
                {kind === 'mission' && (
                    <AgentAccess key={m.id} origin={m.id} {...resources} label="mission" />
                )}
                <Section title="Skills">
                    <Button
                        onClick={() =>
                            edit({
                                title: 'Attach skill',
                                op: 'skill.attach',
                                initial: { target: m.id },
                                fields: [
                                    choice('skill', 'Skill', options(all.skills)),
                                    {
                                        key: 'confirm',
                                        type: 'checkbox',
                                        label: 'Share this private skill and its secrets with everyone here',
                                        when: 'skill',
                                        values: all.skills
                                            .filter((s: any) => s.private)
                                            .map((s: any) => s.id),
                                        required: true,
                                    },
                                ],
                            })
                        }
                    >
                        Attach skill
                    </Button>
                </Section>
                <SecretsPanel target={m.id} />
                {kind !== 'bot' && (
                    <Section title="Local workspace">
                        <code>rally open '#{m.id}'</code>
                    </Section>
                )}
            </PanelBody>
        </Panel>
    );
}
