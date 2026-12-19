# Long conversations

A direct conversation is sent whole. A rebuilt or API session gets every
message after the latest checkpoint, with no message count or byte cap, and a
resumed native session keeps what it holds. Nothing is summarized ahead of time,
on a schedule or while the person is away, and the chat shows no meter, warning
or summary row.

## Exercise the real path

```sh
pnpm exec vitest run server/context-compaction.e2e.test.ts server/chat-commands.e2e.test.ts server/past-chats.e2e.test.ts
pnpm exec vitest run server/context-overflow.test.ts server/context-rebuild.test.ts server/compaction-summary.test.ts server/compaction-archive.test.ts server/context-budget.test.ts server/message-db.test.ts
pnpm exec vitest run server/side-jobs.test.ts server/store.test.ts server/config.test.ts shared/chat-commands.test.ts
pnpm test:packaged-server
```

The fixtures launch the shared isolated server and fake engine and drive it with
`control-dusk`. `server/context-compaction.e2e.test.ts` grows the fake Claude
Code's context each turn (`FAKE_CLAUDE_CONTEXT_GROWTH`) until the fake API
refuses the prompt as too long (`FAKE_CLAUDE_AUTOCOMPACT_AT` with
`DISABLE_AUTO_COMPACT=1`), and reads what the retried turn was sent.

## When the model refuses the conversation as too long

Every engine's turn goes through one coordinator (`server/context-overflow.ts`).
When a turn ends with an error that says the input did not fit the model's
window (`context_length_exceeded`, "prompt is too long", "maximum context
length" and the like; never an output cap or a rate limit), the coordinator
holds that error and the rest of the turn back and:

1. writes **one** checkpoint of everything but the two latest exchanges and the
   message being answered, with the bot's own one-off text call or the helper
   model, or, for an engine with neither (Codex, Pi), the engine's own isolated
   background call: no tools, no session, booked as the bot's upkeep
   (`side-jobs.ts`, booked to the usage ledger either way). The writer
   reads every part of the older history in order, each call carrying the
   draft so far; if any call fails, nothing is written;
2. if the turn had not yet streamed text, called a tool or asked anything, runs
   the same message once more on a new session from that checkpoint. Its
   events carry the first turn's id, so the chat sees one turn;
3. otherwise shows the error as "ran out of room partway through this reply",
   with the checkpoint already written for the next message.

With no checkpoint possible (no writer at all, a failed writer call, nothing
old enough to fold) the error says the
conversation is too long and offers editing the message or a reset. A second
overflow on the retry ends the same way: there is never a second retry.

Claude Code is launched with `DISABLE_AUTO_COMPACT=1`, so it does not
summarize on its own; its `PreCompact`/`SessionStart` hooks still hand back the
latest digests if it compacts anyway. ACP agents keep their own compaction;
when one reports it, its session is resent as before.

### Codex and Pi compact on their own

Neither can be stopped from compacting its own session, so each compaction is
taken once as the session's boundary and dusk writes no summary of its own for
it:

- **Codex** always compacts in the foreground before a request would overflow
  (by 90% of the window at the latest). dusk's launch turns off the rest where
  the installed Codex knows the setting: `model_post_turn_compact_threshold_percent=0`
  from 0.156.0 and `features.async_compaction=false` from 0.163.0
  (`server/drivers/codex-launch-args.ts`). A `contextCompaction` item, or the older
  `thread/compacted` notice, makes the next turn send the bot's context note
  again.
- **Pi**'s switch (`set_auto_compaction`) writes Pi's global settings and also
  turns off its compact-and-retry on overflow, so dusk leaves it on.
  `compaction_start`/`compaction_end` drop the prompt receipt, so the next turn
  sends the whole standing prompt again.

When either engine compacted successfully during a turn and that turn still
ends as too long, the error carries `nativeCompacted` and the coordinator
shows the "too long" error at once: no second summary, no retry. When Pi's own
compaction failed, the overflow goes through the steps above as usual.

The driver tests cover both: `server/drivers/codex.test.ts` (fake modes `compacted` and
`compacted-overflow`, and the version gate on the launch flags) and
`server/drivers/pi.test.ts` (`compaction-overflow` and `compaction-failed-overflow`).

## Reset

The app's **Reset** (asked from `/clear`, `/new` or `/reset` typed alone, or
the chat menu, then confirmed) calls `POST /api/bots/:id/clear` with
`{ "threadId": "…" }`: 200 `{ ok, threadId }`, 409 `thread_busy` while a turn
runs, 400 for a room, 404 for a thread the bot does not own. It appends a
compaction record marked `cleared` after the last message and drops the
thread's native sessions. The bot is sent nothing from before it, session
search and recall skip it, and the chat list hides it, but every message stays
stored. A typed `/clear`, `/new` or `/reset` sent straight to the messages
API is refused with 409 `confirm_reset`; on Telegram and Discord the bridge
asks first and resets on the same command sent again within two minutes.
`/compact` is ordinary text for the bot.

## What a checkpoint holds

A checkpoint (`server/compaction-summary.ts`) is the writer's text under fixed
headings (Goal, Constraints and preferences, Progress, Decisions, Open items
and next steps, Critical context), then three parts no model writes:

- every message the person sent in the folded part, word for word (each cut to
  700 bytes; past 4,400 bytes the opening ask and the newest stay);
- identifiers matched by pattern (links, emails, paths, ids, amounts, dates);
- one line per fold naming
  `task-workspaces/<bot>/<thread>/context-archive/through-<id>.md`, which holds
  the folded part's tool calls with their full results (secrets masked).
  Engines with file tools only.

A later checkpoint carries the earlier one's quotes, identifiers and archive
lines forward. The replay labels it reference only and points the model at
`session_search` for exact details. Room summaries
(`server/host/room-earlier.ts`) use the same checkpoint text.

`scripts/compaction-eval/` measures recall of early facts and task
continuation across two folds of a 42-turn chat on a live model.

## Rooms

A room turn re-sends the room's recent transcript (but see Room sessions
below). Each settled room turn records that bot's last measured prompt for the
room's thread in memory, for as long as the warm process it measures: until
another member's turn dispatches on the same engine in that thread, or the
session idle window or keep-warm hold ends, whichever is later. A room turn the
model refuses as too long goes through the same coordinator: it runs once more
on a fresh session with the room's transcript, and no summary is written.

```sh
pnpm exec vitest run server/room-context.test.ts server/room-sessions.e2e.test.ts
```

### Room sessions (off by default, Claude Code only)

With `"context": { "roomSessions": true }` in config.json (or
`PATCH /api/config`; `DUSK_ROOM_SESSIONS=1` / `0` wins over the file), a room
member whose own provider session is known to hold the room is sent only the
lines that session has not been handed, under one note, instead of the
bounded transcript again. The room remembers, in memory, which native session
ran each member's last turn in a thread, which lines it was handed and how
each read. A line that reads differently now than when it was shown is sent
again, marked as replacing the earlier copy: a teammate's report, whose row
is rendered from the request's state at that moment, and a line with an
attachment, which reads without its tag on the turn that carries the image
and with it afterwards. (A digest row is only given a file list where a
turn took a checkpoint, which room turns do not; it would be sent again
too.) With the setting off nothing is remembered or computed.

Only Claude Code is covered, and only when all of these hold: the CLI is new
enough to declare strict resume (2.1.267), and the turn mounts the
engine-hook channel (on unless `DUSK_HOOKS=0`), which is how the harness hears
that the engine compacted a session. Codex, ACP agents, Pi, Muse Code and the
API models keep the call described above whatever the setting says, and so
does Claude Code without the hook channel.

Every other turn is the call described above, unchanged:

| When | The member's turn |
|---|---|
| Its first turn in the thread, or after a server restart | whole transcript |
| Another member's turn came between, on the same engine instance (the driver keeps one process per thread) | whole transcript |
| Its last turn failed, was stopped, held, timed out, or ended in another session than it began in | whole transcript |
| The model refused its turn as too long (the one retry) | whole transcript, fresh session |
| **Claude Code compacted the session** (`PreCompact`, `SessionStart` with source `compact`) | whole transcript on the same warm session: it holds the CLI's summary now, not the room's lines. Also for a turn that was running when it compacted |
| Its last measured context here is at 80% or more of the model's window | whole transcript, so no delta is handed to a session about to overflow |
| **Its measured context here is lower than after its turn before, in the same native session** | whole transcript. A session's context only grows from one turn's end to the next, so it was compacted, trimmed or replaced, whatever the hooks said |
| Its last turn here ended more than ten minutes ago (the driver's own idle time, counted from when that turn ended, however long it ran) | whole transcript |
| It missed more lines than the window holds | whole transcript |
| Its model, folder, instructions, approval level, tools, connections or `claudeUserMcp` changed, or the engine instance was reloaded | whole transcript |
| A guest's turn | whole transcript, nothing remembered |

A compaction is therefore noticed in two ways: the engine's hook says so
while the turn runs, and, should the hook never arrive, the member's next
reading is lower than the last one kept for that session. A member's last
reading, its record and its place as last speaker are kept for as long as
its turn runs, up to a day (a turn never seen to end is given up after
that), whatever is dispatched in other rooms meanwhile; the record and the
last speaker are kept for the idle time after the member's last turn was
seen to end, the reading for the longer of a day and keep-warm's longest
window, plus two idle times, counted from the same moment. With the hook
delivered, no case is known that leaves a member without a line. What is
still not caught is a compaction on a turn whose hook was lost and whose
reading cannot show it, which is one of these:

- the turn reported no reading (the room keeps the one before, which is not
  lower);
- no earlier reading of that session is held to fall from: the session
  began on that very turn (a reset, a new session after another member's
  turn or a failed one, a refused resume), no turn in it reported a reading
  before, or the member's earlier turns in it ran while the setting was off
  or were not managed (the first room turn after the server starts can go
  out before the CLI's version is confirmed), the member's turn before
  waited more than a day on a person (an open card holds a room turn past
  every timeout; the turn is given up after a day, so its end is not seen
  and it leaves no reading), or the module forgot the thread after a fault
  of its own (it logs one line with the thread's id). The setting case is by design:
  switching it off forgets every reading, so when it is switched on again
  while a session is warm, the first turn back is a start that goes on in
  that session, and a compaction on it has nothing to fall from;
- the turn went on to grow the session past its earlier reading (a long
  turn that began in a small session, or one that compacted early and
  worked on).

The member's next turn is then sent only the new lines although its session
holds the engine's summary in place of the earlier ones, and so is every
turn after it: the session's context grows again from the summary, so no
later reading falls, until another rule in the table gives a start (another
member's turn on the instance, ten quiet minutes, a turn that did not
complete ok, the 80% rule, the room's own reset, or a later compaction
whose hook arrives or whose reading falls). On main the same warm session
would be sent the last lines again on every turn.

Prompt-cache keep-warm (`cacheKeepWarm`, off by default) holds a member's
Claude process past the ten minutes, for its window (three hours by
default, a day at most), and the end of a hold arms the driver's idle timer
once more. It changes nothing about when a member is resumed: a turn more
than ten minutes after the member's last turn ended is a start whatever the
process did. It changes which session that start goes on in: the kept
process takes it, so the session holds more than the record says (safe: a
line sent twice at worst, as on main), and a compaction on that start with
its hook lost is seen only by a reading that outlived the process, which is
why a reading is kept for keep-warm's longest window plus two idle times,
one idle time longer than the process can live after a turn seen to end.

If Claude Code cannot reopen the session, the driver starts a new one from
the whole turn and says so in the room, as it does in a 1:1 chat. Two things
the harness cannot see can make the driver reopen the recorded session from
disk where the turn would otherwise have started a new one: a warm process
that ended by itself, and a change in something only the driver keys its
process on (the project's `.mcp.json`, the account's credentials, a base URL,
a model alias). The session reopened is the recorded one and holds what the
room says it holds; what that costs has not been measured.

```sh
pnpm exec vitest run server/room-sessions.e2e.test.ts
pnpm exec vitest run server/host/room-sessions.test.ts server/host/room-transcript.test.ts server/room-context-settings.test.ts
```

The fixture wraps the fake Claude so every launch records its `--resume` or
`--session-id`, and reads the exact text each room turn's engine received.
It proves: with the setting off a second turn is the whole transcript on the
warm process, as before; with it on, the second turn holds only the new lines
in the same process; a turn after another member's is the whole window on a
new session; so is a turn after a failed one and after a stopped one; Compact
now starts a fresh session with the usual line, and the next turn is a delta
against it; a line posted with `post_to_room` while the member worked arrives
once, in its next turn, under its provenance note; a refused `--resume` ends
with the whole turn on a new session and the driver's notice; after the fake
CLI compacts the session (its hooks reach the harness with the room's thread
and the member) the next turn is the whole window again. No real engine
runs: what a live Claude Code session costs across a resume is not measured
here.
## ACP agents' own readings

An ACP agent reports how full its context is (`usage_update`). The driver marks
that reading `contextReading: "meter"`: a room keeps no reading for an ACP
member, and nothing is folded because of it.

```sh
pnpm exec vitest run server/acp-context-reports.e2e.test.ts server/context-budget.test.ts
```

## Tool history in a rebuilt session

A session rebuilt from the inline replay (an engine switched in mid-thread, a
rewind, a session the provider lost, a compaction) is sent what was said. With
`context.replayToolHistory: true` in config.json, or `DUSK_REPLAY_TOOL_HISTORY=1`
in the server's environment (`0` forces it off), that replay also names each
earlier tool call on one line, between the two messages it ran between, as
`[ran: Bash: pnpm test — failed]` or `[ran: Read: server/config.ts — ok]`. It is
off by default, and off the replay is byte-for-byte what it was.

```sh
pnpm exec vitest run server/replay-tool-history.e2e.test.ts
pnpm exec vitest run server/context-rebuild.test.ts server/replay-settings.test.ts server/turn-context.test.ts server/config.test.ts
```

The fixture's engine runs a command and reads a file each turn. The test rewinds
with `control-dusk edit` and reads the prompt the engine received: no such line
while the setting is off, both lines in order once it is on (the command, and
the file read), and the plain message for every turn that resumes its session.
It then switches the bot to the fixture's Codex and reads what that engine was
sent: the lines for each of Claude's turns. Its evidence is
`<server-log>.replay-tools.json`.

A line shows the tool, what it acted on and `ok`, `failed` or `no result
recorded`. What it acted on is the command beside the chip in the chat, or, for
a call whose chip shows none (a `Read`, a search), one argument from the input
preview behind the chip: the command, file, search pattern or query. A web
address is cut to its scheme and host (`https://hooks.example.com`), wherever it
is the whole target, so no path, query string or password in it is sent. An
input that is one plain string (a Codex web search's query) is used only when it
is a single line of at most 200 characters. Never a tool result, and nothing
else of the preview (a `Write`'s content, an `Edit`'s old and new text).

Each line is put on one line, redacted, cleared of anything that would open a
harness note (`escapeNotes` in `server/peer-provenance.ts`), then clipped to 120
characters; a long path keeps its end. At most 20 lines are sent, the most
recent, only for calls between the first and last replayed message, and only
and the messages selected are the same with the setting on or off. Engines that replay natively
(API models sent the transcript itself) and room turns are unchanged. A call is
still named without a target when its preview is arguments that hold none of
those at the top level. A URL inside a command is left as the command ran.

## Bounds and limitations

Old `context.compactAt`, `autoCompact`, `idleCompactHours`, `rebuildBytes` and
`roomCompactAt` values in config.json, and a bot's `compactAt` and
`freshSession`, are read and ignored. Summed input tokens across tool rounds are
never treated as context size. A mid-reply overflow after the turn acted is not
retried, so a long tool turn on Claude Code can end with that error and the
next message picks up from the checkpoint. A Codex older than 0.156.0 gets
neither launch flag and may still compact in the background or after a reply;
each compaction is still taken as a boundary.
