# Reply while working

## Sub-features

- The person's own message, sent in their one-to-one chat while the bot works,
  gets a quick reply from a small fast model in a separate call, usually within
  a few seconds, as an ordinary bot message (`sideReply: true`, no `turnId`,
  so no tool chips, receipts or "Worked for" fold). The working line stays
  below it. The turn never pauses or stops for it.
- The responder sees where the work stands: the ask, the status line, each
  step still running and for how long, subagents and threads the request
  started that still run, the steps done, the checklist and what the bot told
  the person. It only answers, and never decides what happens to the work: a
  question gets a one-line answer, a detail or correction a short
  acknowledgement, a new request when it fits in ("Sure, right after the
  tests."), and a change is left to the work.
- Where the engine gives a one-off call tools (Claude Code), the responder may
  also read and search the chat's working folder to answer a question about the
  files ("does this change the nav?"): Read, Glob and Grep only, confined to
  that folder by `--restricted`, at most 3 rounds of tool calls
  (`--max-turns 4`) and 8 s. Past either, or on any error, the reply is written
  again without the folder in the time left. Codex (its only file access in
  `codex exec` is its shell), ACP engines, API bots and the helper answer
  without files.
- On Claude Code 2.1.352 and later, a message that reaches the turn while a
  shell command has run for a few seconds in the foreground moves that command
  to the background (the `background_tasks` control request, at most twice per
  message), so the turn reads the message at once instead of after the command.
  The command keeps running as an open step; the turn ends only once it has, so
  nothing the turn started outlives it. Older Claude Code and other engines
  keep the message for the next step.
- Every message then reaches the running turn at its next step with a note that
  quotes the reply as already said, so the turn decides whether it changes the
  work and says only what is new. An engine that cannot take input mid-turn
  gets it first in the queue for the next turn. A reply that is ready only after
  the turn ended is dropped, and the next turn answers the message itself.
- Side replies stay in the chat but are left out of the history a rebuilt
  session replays.
- No quick reply (no writer, an error, a timeout after 15 s, an unreadable
  answer): the message goes into the running turn with a neutral note (take it
  in, or do it as well if it is a separate ask, and keep the earlier task going
  unless told to stop), or is queued first when the turn cannot take it.
- Only bare stop words stop the turn (the person's own Stop); anything longer
  is a message like any other.
- Never in rooms: room messages keep queueing for the room's next turn and room
  routing picks who answers. Never for apps, teammates, routines, relayed
  lines, calls, images, slash commands, an explicit Queue or Send now, or a turn waiting on
  the person. Quick updates while working (`features.quickUpdates`) has no say:
  it only turns on the quick model's own "On it", plan and milestone lines.

## Enter steers, Ctrl/⌘+Enter queues

In a one-to-one chat Enter (a tap of Send on a phone) steers by default: the
line shows in the chat at once as an ordinary user bubble and nothing waits
above the composer. Ctrl/⌘+Enter (a held Send on a phone) is the explicit
queue: only that message waits in the card above the composer, until the turn
ends, on every engine. Settings can swap the two. The send menu's Send now
stops the turn and starts over with the message.

| Engine | How a steer reaches the running turn |
|---|---|
| Claude Code | written to the CLI's stream-json stdin mid-turn; read at the next model call |
| Codex | `turn/steer` on the app-server's live turn |
| API bots (OpenAI-compatible, OpenRouter, Groq, Cerebras, Mistral, Claude API, xAI, ...) | added to the running loop's messages before its next request |
| Pi, Muse Code | the engine's own mid-turn input |
| ACP engines (OpenCode, Gemini, Kimi, Qwen, Copilot, Cursor, Cline, Grok, Droid, Antigravity, Hermes) | no mid-turn input: the line is shown at once and runs first after the turn, which is never stopped for it; only a burst into a turn that has said and done nothing yet stops it so one turn takes both lines |

In advanced mode (`features.advancedStopInComposer`, which follows advanced mode
unless set) the composer's call button is Stop while a turn runs and the call
button again once it ends; where there is no call button (live calls off, a
room) Stop takes the mic's place the same way.

## Who writes the quick reply

The `side-reply` side job (`server/side-jobs.ts`), on the engine running the
thread, in a call of its own beside the turn:

| Engine | Quick reply |
|---|---|
| API bots (OpenAI-compatible, OpenRouter, Groq, Cerebras, Mistral, ...) | the bot's own provider in a separate request, on the engine's fastest model (`fastModelFor`) |
| Claude | a separate one-shot `claude -p` process on the person's Claude sign-in, on Claude Haiku (`claude-haiku-5-5`), in the chat's working folder with only Read, Glob and Grep, or without tools when that look fails |
| Codex | a separate one-shot `codex exec` in an empty folder, on the small model Codex's background route picks |
| ACP engines (OpenCode, Gemini, Kimi, Qwen, Copilot, ...) | a separate one-shot ACP session in its own process, on the engine's default model |
| Pi, Muse Code, Antigravity (no one-off call) | the helper model when one is set, else OpenCode's free backup when installed and the bot's helper switch is not off |

Concurrency: every row is a separate request or process, so it runs while the
turn holds its own session. One-shot CLI processes take longer to start than an
API request.

## Driving it

The responder is scripted with `FAKE_CLAUDE_TEXT_ROUTES` (a file of
`{"marker": "reply"}`; the first marker the one-shot prompt contains wins, so
list the newest message's marker first), and the long task with `--script`,
whose `{"ifSteered": "..."}` step says its text only once a steer arrived.

```sh
FAKE_CLAUDE_TEXT_ROUTES=$PWD/routes.json \
  node --experimental-strip-types scripts/control-dusk.ts ui launch --script "$(cat script.json)"
```

`routes.json`:

```json
{
  "<<<\nonly direct flights please": "Got it, direct flights only.",
  "<<<\nare you doing this yourself?": "Yes, I'm doing this myself."
}
```

`script.json`: an ack, `mcp__agents__set_status`, a search, waits of 12 s
between fetches, `{"ifSteered": "Switching to direct flights only."}` after a
wait, and a 60 s wait before the result.

The preview's composer reaches the fixture over plain loopback, which is not a
person's own send (only a session or the desktop app's is), so send as a paired
person: `POST /api/auth/pairing`, `POST /api/auth/pair` with the code, then
`POST /api/bots/BOT_ID/messages` with `authorization: Bearer TOKEN`. The
renderer shows the result over SSE.

Expected, in `GET /api/bots`: the question's row is `steered: true`, a
`sideReply` bot row follows it within a second and the turn stays busy with its
next tool call after it; the correction gets its `sideReply` acknowledgement and
the turn then says the `ifSteered` text. A bare "stop" gets no reply, a
`stopped: You stopped this.` row and `busy: false`. The server log has one
`side reply: written in THREAD after N ms` line per message.

The permanent form is the `replies while working`, `several things at once in
one chat` and `long step` cases in `server/steer-e2e.test.ts`; routing, timeouts, ordering and who gets a quick
reply are in `server/host/side-replies.test.ts`, and the writer choice in
`server/side-jobs.test.ts`.

### Last exercised

2026-11-17 against the fake engine: answer, steer and stop each 104 to 119 ms
after the message (the fake responder answers at once); light and dark
screenshots in the desktop chat. Not exercised against real engines.

2026-11-24, no quick reply: on the fake engine with `FAKE_CLAUDE_TEXT_FILE`
holding `__FAIL__` (log: `side reply: none ... the message takes its usual
path`), a paired person's second ask reached the running turn with the neutral
note. On Codex with the responder forced to time out, the old raw steer
answered only the second ask and dropped the Word file the first one asked
for; with the note, one reply carried both.
