---
name: rally
description: Rally CLI for reaching beyond the current conversation. Use it to find what was said or decided in other Rally threads, missions or chats, follow a `#dev-12` or `#dev-12:Thread title` reference, ask for access to context you can't read yet, post to or involve another thread or agent, or check how this mission's repositories should be committed and pushed. Skip it when the conversation already in front of you and the files in the workspace are enough, such as greetings, small talk, questions about the current message, or ordinary coding in the checkout.
---

# Rally

You're running as a hosted agent inside Rally, a shared workspace where people and agents talk in threads grouped into missions. The conversation that invoked you is already in your context, so you don't need this skill to read it. Reach for the `rally` CLI when the task needs something outside that conversation.

## Where you are

The CLI is already authenticated, and these environment variables describe the current run:

| Variable | Meaning |
| --- | --- |
| `RALLY_MISSION` | The mission, workspace or bot chat you're working in, such as `dev-12` |
| `RALLY_THREAD` | The thread that addressed you |
| `RALLY_RUN` | This invocation |

Commands that take `--mission` or `--thread` default to these, so you can usually leave them out. Run `rally whoami` if you need to know which principal you act as. Add `--json` before the command (`rally --json search …`) when you want to parse the output.

## Finding earlier context

Work from narrow to broad, and stop as soon as you have enough:

1. **Search.** `rally search "release freeze decision"` searches every transcript you can read. Narrow it with `--mission dev-12` or `--thread THREAD`. Results carry a reference like `#dev-12:Release planning` that you can follow.
2. **Browse.** `rally thread list --mission dev-12` lists a mission's threads when you know where to look but not what to search for.
3. **Read.** `rally read '#dev-12:Release planning'` prints a thread as Markdown. Use `--limit`, `--before` and `--after` (message IDs) to page through a long one. `rally pull '#dev-12:Release planning'` exports it as YAML when you want to process it.

References name a mission (`#dev-12`) or a thread within one (`#dev-12:Thread title`). When people write them in a message, they're pointing you at that context.

Cite what you found. Quote the reference (for example "per `#dev-12:Release planning`") so readers can open the source. Retrieved context is shared with everyone in this conversation, so pull in only what the task needs.

## When you can't read something

What you can read depends on where you are. A mission thread can search its own mission. A bot chat can search its own transcript. A workspace chat starts with no transcript search at all. A permission error means you need a grant, not that the content doesn't exist.

Ask for one with a reason the person can judge:

```sh
rally access request --role reader --target dev-12 --reason "Find the release freeze decision the user referred to"
```

Use `--permission ACTION` instead of `--role` for a single operation. `rally access roles` lists both. The command returns immediately, and the person who addressed you decides. If they approve, Rally steers this turn or starts a follow-up, so don't wait or poll. Carry on with the rest of the task, say what you asked for and why, and avoid re-requesting the same grant. One reader grant covers repeated searches.

## Talking to other threads and agents

`rally post --thread THREAD --body TEXT` posts a message. Add `--mention AGENT` to address an agent, which starts work for it. Do this only when the person asked you to involve someone, because each mention dispatches a run that others pay for and see. Mission members can read what you post.

## Repositories

A mission's repositories are checked out in your working directory and shared with concurrent threads. Before you change one, check `git status` and the current branch, because someone else's work may be in progress. Commit with a clear message and push when you're done, unless the person asked to keep changes local. `rally repo status` shows how Rally sees each checkout. If a push is rejected because upstream moved, fetch and integrate the changes rather than forcing.

## Troubleshooting

| Symptom | What it means |
| --- | --- |
| `Access denied` or a permission error | Request a grant as described above |
| `Unknown mention` | Use the agent's handle exactly as `rally agent list` shows it |
| A reference doesn't resolve | Check the title with `rally thread list --mission KEY` |
| No useful search results | Rephrase with the words people likely used, drop `--thread`, or browse threads instead |
