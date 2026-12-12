# Agents, skills and routines

## Define a role

In Agents, create a handle and choose a model and reasoning effort supported by your provider. Use the optional **Agent instructions** field for guidance that applies across the agent’s conversations. Rally lists the models the harness reports, refreshing the list in the background every 30 minutes, and offers each model's supported reasoning efforts. Reasoning effort defaults to `medium` where the model supports it. Use **Custom model…** for a provider model the harness doesn't list. Give roles the context that makes them useful across tasks. For example, a reviewer can carry the team's compatibility policy and use the same editing and research tools as an implementer. The creator, workspace admins and organisation owner can edit a role. Instruction changes apply to the next hosted turn. A conversation that started under earlier instructions receives the revision as developer instructions with that turn. Inviting an agent snapshots its default model and effort for the mission. Steering or resuming a run keeps the model and effort it started with.

Mention a role in a hosted thread to start it. An agent has one persistent native harness session per thread. Rally delivers unseen messages in order followed by the full addressing message. When the unseen history exceeds 100,000 characters the worker receives a file reference. An interrupted active session resumes with “We got interrupted, continue”. The working pane carries questions, steering and streamed output. Its final reply goes back into the parent conversation.

## Dictation and live voice

The microphone beside the composer's send button records a dictation. Select it again to stop and transcribe. The text appears where the cursor was when recording began, and the message still waits for you to send it. Rally transcribes through the harness's own login. A Codex API key uses OpenAI's `gpt-transcribe`, and a ChatGPT login uses ChatGPT's dictation service. Installations whose provider manages its own credentials (`--bypass-auth`) don't offer dictation. The browser keeps each recording until its text arrives, including across a reload. If transcription fails, a notice above the composer offers **Retry**, **Download** for the original audio, and **Drop it**. Recordings can last about an hour, and the server splits long ones at pauses.

Live voice lets you talk with an agent in real time. Owners and admins choose a voice provider and enter its API key in **Settings → Live voice**. OpenAI's GPT-Live-1.1 is currently the only provider, so the installation needs outbound HTTPS to `api.openai.com`. While the composer is empty and an agent in the conversation is idle, the live button takes the place of send. With more than one agent, it first asks which one to talk to. The voice model holds the conversation and passes requests to the agent as ordinary runs. Both sides of the conversation appear in the thread. The agent's finished answers are posted in full. What the voice model says once it hands a request over, while the agent works and as it summarises the answer aloud, stays out of the thread until you speak again. Ending a call doesn't stop work in progress, and its answer is posted when it finishes.

## Configure the shared environment

Published installations use the worker image their server names. To add system tools such as `tea`, `mise`, or project compilers, build an image derived from `ghcr.io/arctic-hen7/rally-runtime` with the same tag as your server, such as a release tag or `edge`, set `runtime.image` in `config/rally.toml`, and restart the server. The source checkout also supports editing the worker Containerfile in `./runtime` or selecting your own build context with `RALLY_RUNTIME_DIR`. Repositories may carry their own tool versions, scripts and skills.

Keep secret files outside the build context. Rally gives each container the operator's settings for what it does. Agent work, meaning hosted runs, routines and Rally's Git operations in their workspaces, receives the `[runtime]` settings. The harness, which talks to the model provider and holds its credentials, receives the `[harness]` settings. Both sections take the same three settings: `mounts` lists Podman bind specifications with host paths, `env` holds plain environment variables, and `env_file` names a dotenv file for secret ones. Rally reads each env file as a container starts, so saved changes reach new runs. Values reach containers through the Podman client's environment, except `HOME`, `PATH`, `TMPDIR`, `XDG_` and Podman's own `CONTAINERS_`, `CONTAINER_HOST` and `CONTAINER_CONNECTION` variables, which the client reads itself and so receives on its command line. Keep secrets out of those.

Where the harness runs decides who can reach its settings. The default Codex adapter runs it in its own container, so agents never see `[harness]` mounts or variables. A harness that runs inside each run's worker, such as an ACP adapter, receives both sections in that one container, with `[harness]` variables taking precedence. Give agent work only what agents and routines should use, and everything only the harness needs to `[harness]`. To give only chosen missions a host directory, configure it as a [folder](folders.md) instead. Everyone who can author a routine must be trusted with any credentials available to agent work. Use personal Git connections for hosted repository access. Operator-managed secret stores can deliver the mounted files. The engine socket belongs only in the server.

Podman provides the hosted execution boundary. Inside that container the bundled harness can run commands without a second OS sandbox or interactive approval. Hosts using the development-only local engine retain the native workspace sandbox.

With the default Codex adapter, one long-running Codex process serves every conversation from its own `rally-harness` container. It holds the model credentials and receives only the `[harness]` settings, with an isolated home. Each run's commands and file edits execute in that run's own worker container, which Codex reaches through Rally. Rally keeps conversations loaded between runs, so a follow-up starts without waiting for Codex to start. Each run leaves state behind in that process, so Rally restarts it during an idle moment after `harness.recycle` runs, and conversations reload from their native history. When its `[harness]` mounts or environment change, Rally restarts it so new runs start with the saved settings. New runs wait up to `harness.drain` seconds for in-flight ones to finish, and any it cuts short resume in the restarted process. The login's ChatGPT plugins and apps are disabled for hosted agents. With `harness.adapter = "acp"`, each run starts its harness inside its worker container instead.

The bundled default adapter uses Codex app-server over stdio. Set `harness.adapter = "acp"` to use an ACP executable named by `harness.acp_program` (default `codex-acp`), installed in a derived worker image. A replacement ACP executable must support session creation, prompts and session loading for continuity. Codex receives the configured effort on each new turn. With ACP, Rally selects the adapter’s thought-level option or its matching `model[effort]` variant. If the adapter has no effort control, `medium` uses the adapter default and an explicit non-default effort reports an error. Steering support depends on adapter capabilities. The local Codex and Claude Code capture hooks operate independently of this choice.

For a Responses-compatible provider, create an operator-owned Codex configuration like:

```toml
model_provider = "team"
[model_providers.team]
name = "Team gateway"
base_url = "https://gateway.example.org/v1"
env_key = "TEAM_GATEWAY_TOKEN"
wire_api = "responses"
```

Select this file with `harness.config`, set `harness.auth = "provider"`, and put `TEAM_GATEWAY_TOKEN` in the dotenv file named by `harness.env_file`. A provider that needs files in the harness, such as a credential command named under `[model_providers.team.auth]` or a `model_catalog_json` catalogue, gets them through `harness.mounts`, at the paths `codex.toml` names:

```toml
[harness]
config = "codex.toml"
auth = "provider"
env_file = "provider.env"
mounts = ["/srv/gateway/gateway-auth:/usr/local/bin/gateway-auth:ro"]
```

Each role chooses its own model ID. New roles start with `gpt-6.2-sol`. Owners and admins can change the organisation’s small model for chat titles and WIP summaries in **Settings → Models** or with `rally models settings --model MODEL`. It defaults to `gpt-6-luna`.

Rally starts a worker container for each hosted invocation, bind-mounts the mission directory, and removes the container when the invocation finishes. The invocation's skills appear under `.agents/skills` in its workspace, visible only to that container. Concurrent threads share checkout files. Each invocation receives the current secret values. A running invocation, including one receiving steer messages, keeps its launch environment. A routine runs in its own container and temporary workspace.

## Private resources and scoped secrets

In an agent or skill’s **Access** section, choose **Make private** and invite individual people or groups. The creator and workspace administrators can manage access and secrets. Existing attachments survive a change to private. Inviting a private agent permits everyone in that mission to use it. Confirm the audience in the composer when you invite it. Attaching a private skill to an organisation-wide agent exposes that skill and its capabilities to everyone who can use the agent. The skill’s Access section lists its attachments. Hosted searches require both a token grant and access for the human dispatcher.

Open **Manage secrets** on a mission, skill or agent to add, reveal, edit or delete environment variables. A mission member can read and edit that mission’s values. A skill contributes its values wherever it is attached. Direct mission or agent definitions override their own attached skills. If two skills on the same target supply the same key, add an explicit override on the target or detach a skill. At launch the agent environment overlays the mission environment. Agent-only secrets stay within that invocation’s container. The server stores encrypted values and checksums of current values. Local workspaces receive the effective mission values through the CLI.

## Hosted Rally access

A hosted credential is an opaque random 32-byte token. Rally looks up its digest and resolves grants on the server on each call. Grants pair actions with an exact resource, a mission including its threads, or all resources the issuer may use. A hosted agent can inspect the operation catalogue with `rally access roles`. A scoped personal token uses the same grants, for example `rally token create --name reports --role reader --target dev-12`.

Mission threads start with mission recall, bot chats with their own transcript, and workspace chats with no transcript search grant. Use chat or mission settings to grant a role proactively. Pick a mission or workspace and select a specific thread or chat to narrow the grant. For a personal bot that manages work across Rally, choose **Full Rally access** and **All resources I can access**. Select the delegation checkbox when its routines should be allowed that access. Other presets cover reading, participation, coordination, mission management, repository work, editing agents and skills, automation, secrets, account settings, and organisation administration.

During a hosted turn an agent can run `rally access request --role reader --target dev-12 --reason "Find the release decision"`. For a single action use `--permission ACTION` instead. The command returns immediately. The dispatcher sees the reason and can deny, allow for the turn, or allow for the thread or chat. Approval steers an active turn or starts a follow-up if the turn ended. The transcript records the decision.

A bot’s routine defaults to posting, addressing an agent and creating a side session at its destination. A custom routine policy is an array of grants with `target`, `actions` and optional `delegable` fields. A hosted creator can delegate only a subset of its delegable grants. Independent user-authored routines can supply a destination with `--thread`.

The **Loop budget** in organisation settings limits automated dispatches from the same root message. If the held message is still the latest, a person can release it. That message starts a fresh budget. Its runs keep their original dispatcher and access grants.

## Share skills

In Skills, choose **New skill**, give it a name and description, and write its instructions in the Markdown editor. Use **Preview** to check formatting. Rally combines the metadata and instructions into a workspace-local `SKILL.md`. From the CLI use `rally skill create --name reviewer --description "Review proposed changes" --file review.md`. You can also import a Git remote, ref and optional subdirectory. The directory is either one skill, with `SKILL.md` at its root, or a collection, such as a shared skills repository, whose skills each have their own `SKILL.md` in subdirectories. A collection's description lists the skills it contains. Codex finds every nested skill up to five directories below the imported one, while Claude Code only loads skills one folder deep, so Rally warns about a collection when you import it and on its page. For local Claude sessions, import each of its skills separately. Rally fetches the remote on the server, copies regular files and executable scripts, and periodically checks for new revisions. Choose an agent's or mission's skills when you create it, or later from the pencil in the **Skills** section of its details. An agent's Skills section sits above its secrets. A skill's page can also attach it to any agent or mission. From the CLI, attach a skill by ID:

```sh
rally skill import --name release-check --remote https://git.example.org/team/skills.git --ref main --path release-check
rally skill attach --skill SKILL_ID --target dev-12
```

An active invocation holds its skill snapshot, including across an interruption. The next invocation gets the latest successfully imported content. Local workspaces refresh their links on open or sync.

## Build a routine

Create a routine with a name, shell command, optional repositories, and any combination of schedule and webhook triggers. Use the daily or weekdays time picker, select an IANA time zone, or enter a custom cron expression. The form previews the next runs. Choose a working directory relative to the workspace. For example, add a checkout named `automation` on `main`, use `automation` as the working directory and run `./review-event.sh`. Each trigger gets a fresh workspace and a JSON event file at `$RALLY_EVENT`. A five-field cron runs on minute boundaries. The six-field form includes seconds. Under **Routines → Webhooks**, create an endpoint, then generate a named bearer token for each sending service. Copy the token when it is displayed. Add the endpoint as a trigger on one or more of your routines. A sender posts a JSON body to the displayed `/hooks/ID` URL with `Authorization: Bearer TOKEN`. An optional `Idempotency-Key` deduplicates deliveries per sender token. An accepted delivery queues each enabled subscriber once. Revoking a token leaves other senders connected.

Only the webhook owner manages its tokens and subscriptions. When the organisation owner transfers a routine, the transfer preview lists its webhook triggers. Shared endpoints stay with the original owner and disconnect from that routine. An exclusive endpoint can transfer with its existing sender tokens when explicitly selected for handover. Schedule triggers follow the routine.

A script can inspect a PR payload and run a command like this after resolving the mission and agent from its own mapping:

```sh
rally post --thread "$mission" --mention "$agent" --key "$event_id" --body "$review_message"
```

Invite the role beforehand or deliberately pass `--confirm`. Rally attributes the message to the routine. The new agent invocation continues independently as soon as the post succeeds. A routine runs with its owner's authority. Its owner can inspect recent jobs and output. The organisation owner can transfer a routine given its ID. On shutdown a running routine receives a termination signal and has ten seconds to exit. Its script is not replayed. The independently dispatched mission run resumes normally.
