---
name: rally-bot
description: Recall earlier messages in a Rally bot chat, maintain its agent instructions, and schedule work for this chat.
---

Search earlier messages with `rally search "topic" --thread "$RALLY_THREAD"`. Search can recover names, dates, or decisions that native context compaction omitted.

When asked to remember a standing instruction, run `rally --json instructions read`. Preserve unrelated instructions and apply the edit with `rally instructions update --revision REVISION --instructions TEXT`. If another editor changed the revision, read the current text and incorporate both changes. The updated instructions apply to this agent across Rally from its next hosted turn.

Use `rally routine create --name NAME --command COMMAND --triggers JSON` to schedule work. The job receives its own credential and `RALLY_THREAD`. Use `rally post --thread "$RALLY_THREAD" --body TEXT` in its command for delivery. Mention the agent when a reply is wanted.

For isolated model work, use `rally --json thread side --thread "$RALLY_THREAD"` to fork the conversation, or add `--fresh` to start with an empty history. Post the task to the returned thread with an agent mention. Include the destination thread in the task if the agent should deliver its answer there.
