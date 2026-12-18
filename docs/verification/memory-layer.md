# Memory: search, upkeep and the tidy-up

Memory is not recalled automatically: a turn gets the capped memory that loads
with the prompt and, in front of the message, only what that conversation
saved since its memory was loaded; older notes are found when the bot calls
`session_search`. The topic index, until dates and `session_search` only read
memory. Only the bot writes notes, during a turn, with `memory_update` and `memory_log`; a
finished turn writes nothing on its own. Memory upkeep (the nightly tidy-up,
the near-duplicate merge, bounded files and general memory consolidation) is
on unless a bot's switch is off, and every memory write is a journaled,
undoable row. See [the memory guide](../memory.md).

## Exercise the real path

```sh
pnpm exec vitest run server/memory-layer.e2e.test.ts
pnpm exec vitest run server/reply-behaviour.e2e.test.ts
pnpm exec vitest run server/memory-forget.test.ts server/drivers/agents-call.test.ts
pnpm exec vitest run server/memory-entries.test.ts server/recall.test.ts server/memory-upkeep.test.ts server/workspace.test.ts
pnpm exec vitest run server/side-jobs.test.ts server/helper-model.e2e.test.ts
pnpm exec vitest run server/memory-facts.test.ts server/memory-time.test.ts server/memory-migrate.test.ts server/memory-snapshot.test.ts server/memory-trust.test.ts server/memory-v2-writes.test.ts server/memory-consolidate.test.ts
pnpm exec vitest run server/memory-dream.test.ts server/import-distill.test.ts
# local embeddings, with the model files placed once in a folder of your choice
DUSK_MEMORY_EMBED=1 DUSK_MODEL_DIR=/path/to/models pnpm exec vitest run server/memory-embed.test.ts
pnpm exec vitest run src/components/BotSettingsDialog.simple.test.ts src/components/bot-panel/MemoryPage.team.test.ts src/lib/memory.test.ts server/drivers/agents-catalog-wire.test.ts
```

The API fixture launches the shared isolated server with the fake engine. The
tidy-up model call is answered by `FAKE_CLAUDE_TEXT_ROUTES`, a JSON file
mapping a prompt marker (`TIDY_MARKER`) to a reply, re-read on every call so a
step can change it. `FAKE_CLAUDE_PROMPTS` records every turn the engine
received, which shows that no recalled block reaches it.
`FAKE_CLAUDE_TOOL_CALLS_FILE` makes the fake engine call `session_search`, and
`FAKE_CLAUDE_TOOL_RESULTS` records what the tool answered.

Evidence covers:

- A topic file is listed in the prompt with its title and aliases, and leaves it when the bot's memory is switched off.
- A turn's message reaches the engine with no "Recalled for this message" block and without the topic's note; `session_search` called in that turn finds the note.
- An entry past its until date leaves the prompt; one without a date stays.
- A new bot has upkeep on; switched off, **Tidy up now** is refused.
- Upkeep on: a turn that mentions facts about the person ("I'm vegetarian", "the account balance is -10") leaves `MEMORY.md`, the journal and the learned About me lines as they were.
- The tidy-up archives the expired entry and strikes the contradicted one (`Balance is -10` against `Balance is 10`), reports it, and Undo restores the file.
- `server/reply-behaviour.e2e.test.ts` (TZ pinned to Asia/Kolkata, the room-plan agent calling the real agents tools): every bot's prompt, the preview and a real turn's, carries the reply habits and the remember-and-forget guidance. "Remember: …" is in `MEMORY.md`, where **What it remembers** reads, as soon as that turn ends. A question and a task add nothing to the notes or About me, and the remembered facts are not copied into About me. "Forget both" removes them from `MEMORY.md` and About me, leaves no dated line without words, and the bot's tool results name no file. A weekday routine's result says "India time", never `Asia/Calcutta`, and asks for the first run in words. A tap-to-answer card does not hold the chat: a typed reply runs as the next turn and the card stays answerable.
- Background calls book their actual helper model, tokens and cost to the bot's usage.
- With the `helper` setting naming an instance (`server/helper-model.e2e.test.ts`, its own server with the fake Claude, Codex and Pi engines): a Pi bot's compaction summary is written by the helper with the model the setting names, booked as a helper call for that bot, while its memory upkeep stays on Pi's own model; a Codex bot beside it keeps its own background call for the tidy-up, and a Claude bot its own engine and quick model. Without the setting the Pi bot keeps upkeep on its own model and gets the excerpt summary. A Pi bot switched to never use the helper (`PATCH /api/bots/:id` with `helperModel: false`; a wrong type is refused and the switch is in `bots.json`) gets the excerpt summary, with no helper call booked; switched back, the helper may write for it again. A bot created with `settings.helperModel: false`, which is what the sidebar's Duplicate sends for a source kept off the helper (`src/lib/bot-duplicate.test.ts`), has the switch in its saved record before any later request. The second server also shows the setting followed from `config.json` as the file changes, and a settings request unable to set or clear it.

Unit tests add the share limit on small notebooks (no contradiction change below
five entries), a contradiction's loser struck with no new line for what it
still held, the nightly schedule (once a day after the hour, never while the
bot is busy, catching up after sleep), backup pauses, and engines without a
one-shot text call. They also cover expired topic facts disappearing from the
search index after midnight without a file edit, Unicode
topic names, and stopping upkeep writes when its switch changes during a model
call. Search checks use actual index results for signed-number/symbol false
matches and historical files crowding out current topics. The dream writes
nothing to memory, whatever its answer claims, and offers only ideas cited by
two chats, for a day. An import's set-aside notes are kept word for word in
one unverified topic per app, and what an earlier version left waiting is kept
the same way once.

## Past chats after /new

```sh
pnpm exec vitest run server/past-chats.e2e.test.ts server/past-chats.test.ts
```

`server/past-chats.e2e.test.ts` (fake Claude playing each tool call; set
`DUSK_PAST_CHATS_TRANSCRIPTS` to a folder for each step's tool results) proves:

- `/new` writes nothing of the chat it left to memory.
- The new chat's prompt carries the `session_search` guidance.
- `session_search` `scope: "chats"` lists the bot's conversations (title, first and last time, size, opening line, this
  one marked); with words, only the chats that discuss them, most matches first; with `since`, by last activity.
- `thread_id` alone reads a conversation in order a stretch at a time (12,000 characters, lines cut at 2,000);
  `after`, `before` (`"end"` for the latest part) and `around` a hit's message id page through it.
- A detail only the old chat had is found, read and saved with `memory_update`; the next chat has it from memory.
- Another bot's chat is never listed, found or readable by id; naming it with `bot` reads it only while "Can read other
  bots' chats" is on, labelled as that bot's.
- Hours away (a summary) and a bot's fresh session after idle hours both leave the chat readable by `thread_id`.

## Not proven here

The fake engine answers the model steps with scripted JSON, so these tests
prove the plumbing, not the quality of what a real model judges contradictory
or a duplicate. Check that by hand with a real Claude bot: say "remember" with
a preference, read the Memory panel, then press **Tidy up now** after adding a
line that contradicts it.
