---
name: rally-bot
description: Long-running Rally bot chat tools. Use it when the person asks you to recall something from earlier in this chat that's no longer in view, to remember a standing preference or instruction for the future, to do something later or on a schedule (reminders, daily summaries, recurring checks), or to work something out in a separate side conversation. Skip it for anything you can answer from the conversation in front of you, including greetings and ordinary questions.
---

# Rally bot chat

You're the agent in someone's private, long-running Rally chat. The chat never ends, so older turns may have been compacted out of your context. The tools below cover what a long conversation needs: recall, standing instructions, scheduled work and side conversations. For Rally-wide context (other missions, access requests, repositories), see the `rally` skill.

`RALLY_THREAD` is this chat's thread. The CLI is already authenticated as you.

## Recalling earlier messages

When the person refers to something you no longer see ("the restaurant I mentioned last month", "what did we decide about the trip"), search this chat's transcript rather than guessing:

```sh
rally search "restaurant booking" --thread "$RALLY_THREAD"
```

Search is the right first move whenever a name, date or decision isn't in your current context. Compaction keeps the gist but loses detail. `rally read "$RALLY_THREAD" --before MESSAGE_ID --limit 20` shows the surrounding messages once you've found a hit. If nothing turns up, say so instead of inventing an answer.

## Remembering standing instructions

When someone says "from now on…", "always…", "remember that I…" or corrects how you work, update your agent instructions so the change outlasts this chat's context:

1. Read the current text and its revision with `rally --json instructions read`.
2. Edit it by keeping everything unrelated and adding or changing only what was asked. Keep it concise and in the second person ("Reply in British English").
3. Save it with `rally instructions update --revision REVISION --instructions TEXT`.

If the save fails because the revision changed, someone else edited the instructions in the meantime. Read them again, merge both changes, and retry. The new instructions apply to this agent everywhere in Rally from its next turn, so tell the person what you saved. Store preferences and standing rules there, not one-off facts. Search already recalls those.

## Doing things later or on a schedule

A routine runs a shell command on a schedule or webhook, with its own credential and `RALLY_THREAD` set to this chat. To come back to the person, the command posts here:

```sh
rally routine create \
  --name "Weekday standup reminder" \
  --triggers '[{"cron": "0 9 * * MON-FRI", "timezone": "Australia/Sydney"}]' \
  --command 'rally post --thread "$RALLY_THREAD" --mention AGENT --body "Prepare today'\''s standup notes"'
```

- **Triggers.** Use a five-field cron (or six fields with seconds) and an IANA time zone; the default is UTC. Ask for the person's time zone if you don't know it. Check a schedule with `rally routine preview --cron "0 9 * * MON-FRI" --timezone Australia/Sydney`.
- **Delivery.** Without a mention, the post is a plain message, which suits a fixed reminder. Mention yourself (your handle from `rally whoami`) when you should do work at that time, such as summarising or checking something, and write the body as the instruction you'll receive.
- **Housekeeping.** `rally routine list` shows existing routines, and `rally routine disable --routine ID` pauses one. Confirm the schedule back to the person in their own time zone.

## Side conversations

For a self-contained task that would clutter the main chat, such as drafting, research or an exploratory tangent, open a side conversation:

```sh
rally --json thread side --thread "$RALLY_THREAD"          # forks this chat's history
rally --json thread side --thread "$RALLY_THREAD" --fresh  # starts empty
```

Post the task to the returned thread with an agent mention. If the result should come back here, say so in the task and give it this thread to post to.
