# Working in missions

A mission holds the branches and discussions for a discrete piece of work. You can create a mission on its own or group it under a topic such as **Development**. Rally assigns a mission key and opens the main thread. Missions created under a topic use its key prefix, such as `dev-12`. You can begin discussing the problem before attaching a repository. The mission manifest lives in PostgreSQL.

## Conversations

Post a message, mention a teammate, or address an agent with `@`. Confirming a new participant gives them access to the whole mission, including earlier conversations. You can also grant access in the mission details panel. Owners can create groups in Settings and manage their membership. Shared missions are visible to invited people, their invited groups, admins and the organisation owner. A private mission is visible only to its creator. Inviting another person requires the creator to confirm sharing first.

Use the thread selector to open a separate discussion about the same task. The main conversation keeps its place even if renamed. External sessions contain transcripts from local clients. Continue those sessions in their original client. A thread reference can include spaces and colons, for example `#dev-12:Payment errors: wording`. Quote references in the shell. Thread IDs remain usable after a rename.

An idle agent in a one-human, one-agent conversation receives ordinary messages automatically. In other conversations, explicitly mention each agent you want. Mentioning a working agent steers its current invocation. On desktop, the activity pane shows streamed text and questions. On a phone, tap the activity under the addressing message. Any mission member can steer, answer, or stop the run. Other messages stay in the conversation until the agent is next addressed.

## Workspaces and bot chats

Use **Workspaces → New workspace** for a collection of chats with one agent. Open the workspace name to manage its settings and browse chats. Open a chat to read or continue that conversation. The agent is fixed when you create the workspace. New workspaces are private. Sharing lets invited people, invited groups and admins browse the chats, create chats, and fork another person’s conversation. Only the person who started a hosted chat can send, steer, answer questions or change its model. A local harness chat appears as a read-only transcript. Watch someone else’s chat using its notification bell.

Use **Bot chats → New bot chat** for a private, ongoing conversation with one agent. Rally keeps one such conversation per user and agent. The bot can search its transcript, create routines targeting the chat and update its agent instructions. The harness handles context compaction. The transcript stays available after compaction.

The fork menu offers a persistent fork or an ephemeral side chat. Each starts with the visible conversation so far. A compatible, completed native session can supply the harness context. A side chat stays out of regular navigation and archives when its work finishes. A routine can create a side chat, dispatch work there, then use ordinary Rally commands to deliver the result. There is no ongoing synchronization between forks.

| Input | Default web action | CLI post |
| --- | --- | --- |
| Empty composer | Send disabled | A body is required |
| One human and one agent, or explicitly addressed idle agents | Start the addressed agents | Start the addressed agents |
| Addressed agent working | Enter or the send icon steers. The adjacent menu also offers queueing | Queue. Use `--steer` for live steering |
| Mixed idle and working targets | Start the idle agents and steer the working agents. Queue changes how busy targets receive the message | Start idle targets and queue busy targets |
| Several participants, no agent addressed | Post to the thread | Post to the thread |

The model picker chooses an agent, model and reasoning effort from the harness's model list, or a custom model. A single agent in the conversation or a single addressed agent is preselected. A choice takes effect as soon as you make it. Changes apply to future turns for that agent in this conversation. An agent you mention for the first time also appears in the picker, and its choice takes effect when you send the message that brings it in. Errors appear in the transcript and a follow-up message can use another model.

## Bringing context across missions

Use Search or `rally search` to retrieve decisions from hosted, external, and working conversations. Add a mission or thread reference using the composer. The agent receives the identifier and can fetch the original Markdown. Linking a source gives the dispatch access to the linked content. Replies may disclose it to **every member of the destination mission**. The source mission keeps its own membership.

A hosted mission run starts with search access to its own mission. Additional grants remain subject to the dispatcher’s current access. When another person steers that active run, subsequent broad searches use the intersection of the participating users' access. An explicitly linked source remains available to the run. Material already delivered to the harness can appear in later replies in that thread. A new dispatch uses its own dispatcher's retrieval authority. Roles can post from their active invocation to the hosted conversation that addressed them.

## Git branches and recovery

In mission details, add a short checkout name, original clone URL, branch and personal Git connection. Every member can operate on that repository through the delegated account. [Git access and handover](git-connections.md)

Each workspace repository is a child of the mission root. Attached [host folders](folders.md) appear beside the checkouts. Rally fetches periodically and on **Refresh**. Clean, idle checkouts advance by fast-forward. A running agent keeps its working tree while a safe update waits. A changed, divergent, or conflicted checkout keeps its local contents and reports its state above the composer. Multiple agents in a mission share writable files. Fork the mission for independent branches and workspaces.

For ordinary changes, commit and push. Include “Push immediately after committing unless asked to keep the branch local” in role instructions when appropriate. **WIP commit** can generate a subject using eight recent messages, changed paths and a bounded diff. A normal WIP commit stays local until pushed.

When upstream has moved, use **WIP on new branch** to publish the local work under `rally/wip/…`. If the work is already committed locally, it publishes those commits directly. Fetch that branch, resolve the work against the original branch locally and push the result. Refresh in Rally. Once the original upstream contains both recovery tips and the workspace is clean and idle, Rally returns to the original branch and removes the recovery branch it created. A squash or cherry-pick changes commit identity. After verifying the result yourself, use **Return to original** or `rally repo return`. The explicit return preserves the recovery branch for inspection. You can also ask an agent to resolve an actual merge in the workspace.

## Inbox and devices

The inbox records direct mentions, agent questions and outcomes for work you dispatched. Use the bell in a thread to follow all messages or mute ordinary activity. Marking items read and thread subscriptions follow your account. Open an inbox item to return to its thread or working pane.

On a secure origin, install Rally through the browser's PWA menu. In Settings, enable push separately on each device and accept the browser permission dialog. The operator must configure VAPID for background notifications.

Use the push preferences in Settings to choose mentions, questions, outcomes and followed threads across all your subscribed devices. The inbox remains available when device delivery is disabled.

## Mission statuses and administrators

Every mission starts in Open. Use the status picker beneath the mission title to move it through your workflow. The owner or an admin can create, rename, recolor and remove unused statuses in Settings. Renaming a status keeps existing assignments. Missions in Done remain accessible in the sidebar and search.

The owner can invite a local user as an admin or promote a signed-in OIDC user in Settings under **Account roles**. An admin can read and manage shared missions and workspaces. Only the owner can invite human users and grant or remove admin access. Demoting an admin restores their ordinary membership and group grants.
