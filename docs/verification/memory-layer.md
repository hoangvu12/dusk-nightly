# Memory: the library, recall, overnight updates and Vault contacts

A bot's memory is a library of facts in `messages.db`, written only during a
turn with `memory_update` (or by the person in the panel) and found with
`recall_memory`. Each turn loads the standing rules, the newest shared-profile
lines and the bot's newest notes; nothing is recalled on its own. Overnight
upkeep writes Day / Week / Month updates from one-to-one chats and never adds a
fact. Contact details live in the Vault's sealed Contacts, one field at a time
through `vault_contact`. See [the memory guide](../memory.md).

## Tests

```sh
pnpm exec vitest run server/memory-library.test.ts server/memory-library-tools.test.ts server/memory-library-import.test.ts
pnpm exec vitest run server/memory-digests.test.ts server/memory-upkeep.test.ts server/memory-upkeep-lifecycle.test.ts server/memory-upkeep-writes.test.ts server/memory-dream.test.ts
pnpm exec vitest run server/host/vault-contacts.test.ts server/host/proactive-tools.test.ts server/drivers/agents-catalog-wire.test.ts
pnpm exec vitest run server/remote-thread-persona.e2e.test.ts server/outside-lineage.e2e.test.ts server/prompt-surface.e2e.test.ts server/memory-room-prompt.e2e.test.ts
pnpm exec vitest run src/components/bot-panel/MemoryPage.library.dom.test.ts src/components/VaultContacts.dom.test.ts src/lib/memory-library.test.ts
```

What they cover:

- **Store** (`memory-library.test.ts`): files per person, place, organisation and workstream; one copy of the same fact; exact forget; recall by words, path or `within`, with the literal fallback and the limit; restoring a removed fact as it was.
- **Tool policy and prompt** (`memory-library-tools.test.ts`): a change written as the new fact then the exact old line forgotten; a `world` fact that does not name its subject and a contact detail refused; `profile` and `journal` read-only; a worker changes nothing; the shared profile written only from a direct conversation, and each bot forgets only its own lines there; a standing rule only from the person's own message; a turn that read outside content holds what the person did not say for review; a bot's notes shown only to that bot and the shared profile to every bot with who saved it; the section changes as soon as a fact is forgotten; a turn without memory tools is told so.
- **Import** (`memory-library-import.test.ts`): every older line accounted for, rules kept as rules, contact details held for review, the originals sealed; no second import; rollback with the changes made since; About me's learned lines moved with their writer and put back on rollback; notes from another assistant held for review, saved once.
- **Updates** (`memory-digests.test.ts`): one update per active day citing its source and a closed week rolled up; a failed day left for the next run and a finished day never written twice; updates citing a deleted chat dropped with their week and rebuilt without it; contact details and instructions kept out.
- **Upkeep** (`memory-upkeep*.test.ts`, `memory-dream.test.ts`): once a day after the hour, never while the bot is busy, single-flight across a restart, one state write per tick; the dream writes nothing to memory and offers only ideas seen in two chats.
- **Vault contacts** (`vault-contacts.test.ts`, `VaultContacts.dom.test.ts`): one field of one contact, the file sealed on disk, owners kept apart, a name that fits two asked about, a bot's new detail merged, contact details recognised in a sentence; Settings lists contacts with counts, never the details.
- **Wire and end to end**: `agents-catalog-wire.test.ts` lists the memory tools' schemas; `remote-thread-persona.e2e` saves a thread's note on the bot's own device and nowhere else; `outside-lineage.e2e` holds a confined turn's memory write on a card; `prompt-surface.e2e` keeps the prompt under its cap; `memory-room-prompt.e2e` gives a room turn the `memory_update` guidance; `proactive-tools.test.ts` applies the same person-only trust to standing preferences and promises.
- **Panel** (`MemoryPage.library.dom.test.ts`, `src/lib/memory-library.test.ts`): rules, the shared profile with who saved it and people by name; forget by id and Undo; too late to undo; keep or remove a line waiting for review; no updates yet.

## Exercise the real path

Launch an isolated fixture as [the verification guide](README.md#launch)
describes; never point these steps at a running app. Script the fake engine to
save and then find a fact:

```sh
cat > /tmp/memory-calls.json <<'EOF'
[
  { "name": "memory_update", "server": "agents", "for": "remember", "input": { "action": "write", "type": "world", "fact": "Sally Kim is the person's sister and lives in Porto", "meta": { "kind": "person", "name": "Sally Kim" } } },
  { "name": "recall_memory", "server": "agents", "for": "where", "input": { "query": "Sally Porto" } }
]
EOF
FAKE_CLAUDE_TOOL_CALLS_FILE=/tmp/memory-calls.json \
FAKE_CLAUDE_TOOL_RESULTS=/tmp/memory-results.ndjson \
FAKE_CLAUDE_PROMPTS=/tmp/memory-prompts.ndjson \
  node --experimental-strip-types scripts/control-dusk.ts launch
```

From a second terminal, with the printed URL:

```sh
pnpm control:dusk new-bot --name Probe --url http://127.0.0.1:PORT
pnpm control:dusk send --bot BOT_ID --text "remember my sister Sally lives in Porto" --url http://127.0.0.1:PORT
pnpm control:dusk wait --bot BOT_ID --timeout 30 --url http://127.0.0.1:PORT
curl -s "http://127.0.0.1:PORT/api/bots/BOT_ID/library"
pnpm control:dusk send --bot BOT_ID --text "where does Sally live?" --url http://127.0.0.1:PORT
pnpm control:dusk wait --bot BOT_ID --timeout 30 --url http://127.0.0.1:PORT
```

Expect:

- The first tool result in `/tmp/memory-results.ndjson` is `saved` with path
  `/bot/person/sally-kim`, and `GET /api/bots/BOT_ID/library` lists the fact
  under `facts`.
- The second turn's prompt in `/tmp/memory-prompts.ndjson` carries the fact in
  its Memory section ("Your recent notes"), and the `recall_memory` result
  lists it with its day, type and path.
- Changing the script's fact to hold an email address makes the write fail
  with the Vault message, and nothing is added to the library.
- `DELETE /api/bots/BOT_ID/library/facts/FACT_ID` returns an `undo` id, and
  `POST /api/bots/BOT_ID/library/undo/UNDO_ID` brings the fact back with its
  day.

## Not proven here

The fake engine answers the updates and the dream with scripted JSON, so these
tests prove the plumbing, not how well a real model judges what to save or
writes a day's update. Check that by hand with a real Claude bot in a separate
data folder: tell it a lasting fact and a one-off request, read the Memory
panel, then the next morning read **Updates**.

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
