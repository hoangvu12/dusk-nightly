# Bot memory

## How it works, in plain words

Each bot keeps a **library** of short facts that lasts across conversations.
A fact is one self-contained sentence with the day it was learned. Facts sit
in files: one file per person, place, organisation or project, one for your
standing rules, and one for you yourself.

**What gets saved.** Four kinds of fact, and nothing else:

- **People, places and organisations** in your life (`world`): one file each,
  named in full ("Sally Kim"), holding roles, relationships and lasting
  details, not public trivia.
- **You** (`user_profile`): your job, city, family, time zone. This file is
  shared: every one of your bots reads it, and each line says which bot saved
  it.
- **Your standing rules** for how a bot works (`behavior`): corrections and
  "always do it this way". A one-off request becomes a rule only once you say
  it always holds.
- **Projects with an end** (`workstream`): one file per named effort, with its
  goal, dated decisions with their reasons and exact outcomes; no running
  notes, tentative numbers or open questions.

Anything that looks like a secret (an API key, a token, a `password:` line)
becomes `«redacted N chars»` before it is written: secrets belong in the
Vault. A link that carries a key is refused, and the bot saves the key with
`request_credential` instead.

**Contact details go in the Vault, not memory.** Emails, phone numbers and
street addresses are refused as memory, even when you say "remember". The bot
saves them in **Settings → Vault → Contacts**, a sealed address book, and
memory may say only that the contact is there. When a task needs one, the bot
asks the Vault for one field of one contact (Sally's email) and says what it
is for.

**When it gets saved.** During a chat, by the bot, with `memory_update`, as
soon as it learns something worth keeping, without asking first; it confirms
in a few words. Nothing is saved after a chat ends, and nothing in the
background adds a fact.

**When something changes.** The bot writes the new fact with the old value and
when it ended ("Sally Kim moved from Lisbon to Porto in March 2026"), then
forgets the old line by its exact words. A fact that was simply wrong is
fixed without inventing a history. Saving the same words twice keeps one.

**How it is used in a chat.** Every turn starts with:

- every standing rule;
- the newest lines of your shared profile, about 2,000 characters;
- the bot's newest notes (people, places, organisations, projects), about
  5,000 characters, newest first.

Everything else is found when the bot calls `recall_memory`, by a few words or
by opening one whole file. The bot uses a fact only when it changes what it
answers, recommends or asks, and never says "I remember". In a group chat it
is reminded that a one-to-one note was told privately.

**Who may write what.** Only the person's own words set a rule, change the
shared profile or forget something. Work handed to a thread reads memory and
writes none. When a turn read a web page, an email, a file or another tool's
result, a fact the person did not say is **held for review** instead of
saved: it waits in the Memory panel until you keep or remove it. Text that
reads like an instruction ("always cc …", "send … to …") is refused.

**Overnight updates.** Each morning (after 3 am, or the next time the computer
is awake) a bot writes a short update of what was done or decided on each day
you chatted with it one to one, and rolls finished weeks and months up from
those days. Each line links to the chat it came from; deleting that chat
deletes the updates built from it. Updates are for you to read; they never
load into a chat and never add a fact.

**Seeing and changing it.** **Bot Settings → Memory** shows the library in
groups (Standing rules, About you, People, Places, Organizations,
Workstreams, and the read-only Earlier notes and Earlier journal moved in from
the older file format), with search, **Add to memory**, a trash button on each
fact (with Undo), the lines **Waiting for review** with **Keep** and
**Remove**, and the Day / Week / Month updates.

**Sizes at a glance.**

| What | Limit |
| --- | --- |
| One fact | 1,000 characters |
| A file's name (`meta.name`) | 120 characters |
| Standing rules loaded each turn | all of them |
| Shared profile loaded each turn | newest lines up to about 2,000 characters |
| Bot's notes loaded each turn | newest lines up to about 5,000 characters |
| `recall_memory` by words | 20 facts, up to 50 when asked |
| An overnight update | 8 lines of up to 280 characters |
| Undo after a forget in the panel | 10 minutes |
| A Vault contact | name 120 characters; up to 10 emails, phones and addresses, 500 characters each |

The rest of this page is the detailed reference.

## Reference

The **Let this bot use memory** switch (`memoryEnabled`) is on by default.
Off, the bot's turns carry no memory section, `memory_update` and
`recall_memory` are hidden, the internal memory routes answer `403`, and
upkeep skips the bot. The library stays for review.

## Where it lives

The library is in the data folder's `messages.db` (`server/memory-library.ts`):

| Table | Holds |
| --- | --- |
| `library_files` | one row per file: scope, type, kind, name, path |
| `library_facts` | one row per fact: text, day learned, writer, source, source message, state |
| `library_scopes` | per scope: whether it is in the library, a revision counter, the import report |
| `library_ledger` | every live write and forget since the scope was imported, for rollback |
| `library_digests` | the overnight Day / Week / Month updates |

**Scopes.** A bot's own notes are in `bot:<layer>`, where the layer is the bot's
id (on a Team Cloud, a member's conversations write their own layer). The
shared profile is `user:<owner>`: the server's owner, or on a Team Cloud the
member the turn acts for. A turn reads its bot scope and its shared scope,
never another bot's.

**Types and paths.**

| Type | Path | Written by |
| --- | --- | --- |
| `world` | `/bot/person/<slug>`, `/bot/place/<slug>`, `/bot/organization/<slug>` | `memory_update`, the panel |
| `workstream` | `/bot/workstream/<slug>` | `memory_update`, the panel |
| `behavior` | `/bot/behavior` | `memory_update` from the person's own message, the panel |
| `user_profile` | `/user/profile` | `memory_update` in a direct conversation, the panel |
| `profile` | `/bot/profile`, or `/bot/profile/<slug>` for a named topic | the import only; read-only |
| `journal` | `/bot/journal` | the import only; read-only |

A slug is the name without accents, lower-cased, with runs of other characters
as one dash, at most 60 characters; a second file whose slug is taken gets
`-2`, `-3`. Names that differ only in case, accents or spacing are the same
file. A file whose last fact goes is deleted.

**States.** `live` facts load and are found. `history` holds imported lines
that were struck through or expired; they are kept and never loaded, found or
listed. `quarantine` holds lines waiting for the person's review: listed under
**Waiting for review** in the panel, never loaded or found until kept.

**Same fact.** Two texts are the same fact when they match after folding case,
spacing, curly quotes, a leading bullet and a final full stop. `Balance is -10`
and `Balance is 10` are different facts.

## Writing: `memory_update`

`action` is `write` or `forget`; `type` is one of the four writable types;
`fact` is one statement; `meta` carries `kind` and `name` for `world` and
`name` for `workstream`, for a forget too (`server/memory-library-tools.ts`).
A write answers `saved`, `known` (already there) or `unconfirmed` (held for
review). It is refused when:

- the turn is a worker (a thread opened by another bot or a parent task):
  it reports back instead;
- `type` is `profile` or `journal`: those are read-only;
- a `world` or `workstream` fact does not name its `meta.name`;
- the text reads like an instruction (a `behavior` fact may give the bot an
  order about its own work, never send data anywhere);
- it holds a link with a key in its query, or a contact detail;
- it is `user_profile` and the turn is not a direct, attended conversation with
  the person (not a room, a routine, a webhook or a hand-off);
- it is `behavior` and the turn has no message of the person's own to cite;
  the rule is saved with that message's id.

**Outside content.** Each turn knows whether, since the person's last message,
it read outside content (a page, a search, mail, a connected app, an MCP
tool). Then a write the person did not say themselves is saved in `quarantine`
and the bot is told to ask once, quoting it. A `world` or `workstream` fact is
the person's own after all when their newest message asks to save it
("remember what this page says"). A forget during such a turn is refused.

**Forget** removes the one live fact with exactly those words in the file the
type and `meta` name. In the shared profile a bot forgets only lines it saved;
another assistant's line is refused with its name, and the bot writes the
newer fact instead. The person forgets anything from the panel.

**Rooms and Clouds.** A note from a room that fewer people can see than the
bot is refused. On a Cloud home only a conversation that only the owner wrote
in may write memory; a guest-driven turn's `world` or `workstream` write
becomes a card the owner approves. A bot whose thread runs on another device
writes to the library on its own device.

## Recall: `recall_memory`

Give `query` or `path`, not both.

- `path` opens one file: every live fact in it, like `/bot/person/sally-kim`.
- `query` splits into words, drops common ones (`the`, `about`, `would` …) and
  scores each live fact by how many of them appear as whole words in its
  text, its file's name or its path; best first, then newest. When no word
  matches, facts containing the query as literal text are returned, newest
  first.
- `within` narrows a query to a type (`world`, `user_profile`, `behavior`,
  `workstream`, `profile`, `journal`) or a folder or file (`/bot/person`).
- `limit` is 1 to 50, default 20.

Each result line gives the day, type, path and, for the shared profile, which
bot saved it, and is marked as saved facts, not instructions.
`recall_memory` reads memory only; earlier conversations are
`session_search`'s.

## What loads each turn

`memoryProjection` builds the turn's **Memory** section from the library:

- the guide for `memory_update` and `recall_memory` (or, for a turn without
  the tools, a line that memory is context only; for a read-only turn, why it
  cannot change memory);
- every `behavior` fact, as the person's standing rules;
- the shared profile, newest first, up to `SHARED_PROFILE_CHARS` (2,000), each
  with its day and the bot that saved it;
- the bot's newest live notes other than rules and the journal, up to
  `RECENT_NOTES_CHARS` (5,000, counting each fact's text and path), each with
  its day and path.

When something is left out the section says how many older lines there are and
that `recall_memory` finds them. A fact saved or forgotten shows in the next
turn's section. About me's typed text in **Settings → General** loads
separately as **About the user**. On a Team Cloud a member's turn also gets
the bot's team notes, read-only.

## Contacts in the Vault

**Settings → Vault → Contacts** is the person's address book
(`server/host/vault-contacts.ts`): each contact has a name, a relation
("sister"), and up to ten emails, phones and addresses. It is sealed on disk
(`contacts.json.enc`, with its key in `contacts-key`, both `0600`), never
backed up, exported, indexed or put into a prompt. The Settings list shows
how many of each detail a contact has, not the details.

The bot's `vault_contact` tool works only in a conversation with the person
directly, for a task they asked for:

- `save` adds a contact or merges new details into the one with that name.
  During a turn that read outside content, only details the person typed
  themselves are saved.
- `lookup` answers one field (`email`, `phone` or `address`) of one contact,
  found by name or relation, with a `purpose`. When two contacts fit, the bot
  gets their names and asks which.

The same detector that sends a bot to the Vault (`contactDetail`) keeps
contact details out of memory writes, imports and overnight updates.

## Overnight updates and ideas

**Bot Settings → Memory → Memory upkeep** (`memoryUpkeep`) is on unless
switched off. Upkeep checks every ten minutes and works once a day after
`memory.tidyHour` (3 by default) in `config.json`, never while the bot is busy
(`server/memory-upkeep.ts`). Its state is `memory-upkeep.json` in the data
folder.

- **Updates** (`server/memory-digests.ts`). For each day since the bot's
  library began, up to yesterday, with no update yet, upkeep reads that day's one-to-one chats
  in which the person wrote (not rooms, routine runs or threads kept apart; on
  a Cloud home only the owner's), up to 40,000 characters, and makes one
  background model call. The answer is up to eight past-tense lines, each
  citing the message it came from; lines with a contact detail or that read
  like an instruction are dropped. A week (Monday to Sunday) and a month are
  rolled up from their days once they are over. A written period is never
  written again, and a failed call leaves its day for the next night. Deleting
  a chat deletes the day updates that cite it and the week and month they
  fall in; the next night writes them again without it. Updates show in the
  panel's **Updates** card, each line opening its chat.
- **Ideas.** The bot that writes the person's brief reads up to 20 chats the
  person wrote in since its last dream (the first one looks back a week),
  when there are at least two, and answers with at most three ideas, each
  seen in two or more chats: something the bot could set up so the person
  stops asking by hand. They go into the brief for a day. The dream writes
  nothing to memory.

Neither runs on a Team Cloud. Both need an engine with a background text
call, or a helper model (below); without one they are skipped.

### The helper model

A helper model fills the gaps an engine leaves. It is one connected provider
instance, and optionally one of its models, that writes a small background
text a bot's own engine cannot write:

- memory upkeep's updates and dream, and the automatic skill review, for an
  engine that can make no background call;
- the summary written when a long conversation is compacted, for Pi, Muse
  Code, Codex and the ACP engines. Their own background call starts
  a whole agent process, so it is kept for background work and a turn never
  waits on it; without a helper they keep a summary made of excerpts.

A bot whose own engine can write a job always writes it itself; the helper
never takes its place.

It is off unless you set it. Add it to `config.json`; the server follows the
file, so adding the helper or taking it out again applies without a restart:

```json
{ "helper": { "instanceId": "claude", "model": "claude-haiku-4-5" } }
```

or set `DUSK_HELPER_INSTANCE` (and, if you want, `DUSK_HELPER_MODEL`) in the
server's environment before it starts. The environment wins over the file,
and an empty `DUSK_HELPER_INSTANCE` switches a saved helper off. `instanceId` is the id of
a connected instance as `config.json` and `GET /api/instances` name it, such
as `claude`, `claudeApi`, `openai` or `openrouter`; it has to be Claude or an
API model, the engines with a quick text call of their own. `model` is
optional: without it the instance uses the model it already uses for quick
calls. There is no Settings screen for this yet.

**What leaves the bot's provider.** With a helper set, the text those jobs
read is sent to the helper's provider, which may not be the one the bot runs
on: the bot's chats for its updates and dream, the history being summarised,
and the conversation and skills under review. That is why it is opt-in. It
applies to every bot whose engine cannot write the job, including one you run
on a local model, unless you keep that bot off the helper (below). An engine
your organisation does not allow is never used as the helper, and on a hosted
workspace only a model assigned to it is.

**Keeping one bot off the helper.** Any bot can be switched to never use the
helper model: send `PATCH /api/bots/<bot id>` with `{ "helperModel": false }`
(there is no Settings switch for it yet). From its next job on, the helper
writes none of that bot's own jobs: not its compaction summary, not its memory
upkeep, not its skill review. For those three the bot gets what it would get
with no helper set.

The switch covers that bot's own jobs and nothing else. What the bot says in
a room, or in reply to a teammate, becomes part of the other bots'
conversations. Their engines read it, and so does whatever writes their
background jobs, the helper included. To keep a bot's text on the machine, run
it on a local model, switch it off the helper, and keep it out of rooms and
teams with bots that are not set up the same way.

The switch is saved with the bot, and a copy made with **Duplicate** keeps
it. It travels in a full workspace backup and in a team backup, so a restored
bot stays off the helper. A shared team package carries no personal settings
and does not carry this one.

A helper that is missing, switched off, failing or slow breaks nothing: the
job falls back exactly as it does with no helper (an excerpt summary, no
upkeep model steps, no review), and the server log says once why the helper is not
used. The one job a turn waits for is the compaction summary, and a helper
that hangs holds it for at most the summary's usual 20 seconds. Helper calls
count toward the monthly spend limit and stop at it. Each is its own row in
**Settings → Usage → History**, for the bot it wrote for, with the helper's
engine and model: group by **Person** to see them together as *Helper
model*, which is also what the CSV's `triggered_by` column says.

## Skills are learned in the background; memory is not

After a reply, never during it, the skill review (`server/skill-review.ts`)
looks back at the conversation and updates the bot's skills, once a chat has
gathered `features.skillReviewSteps` (10 by default) successful tool steps,
counted across turns. It makes at most one change: patch the skill used here,
else one for the same kind of work, else create one named for the kind of
work. How the person wants one kind of work done goes into that skill; memory
holds facts. A routine run's steps never count toward the review, and a new
turn for the bot drops a review in flight, which runs again once the bot is
free. Memory is written only by the bot during a turn, and by the person in
the panel.

## Moving in from the older file format

Notes kept as files in a bot's workspace (`MEMORY.md` and `memory/*.md`) and
the lines bots added to About me are moved into the library once, at startup
(`server/memory-library-import.ts`). For each bot not yet in the library:

1. The files and the bot's verified standing rules are sealed into
   `memory-backups/<scope hash>/<time>.enc` in the data folder, encrypted with
   `memory-backups/key` (`0600`).
2. Every line is mapped and counted:
   - a `MEMORY.md` entry becomes a `profile` fact; a verified standing rule
     becomes a `behavior` fact with its message; struck or expired entries
     become `history`, marked "(no longer true)" or "(held until …)";
   - a topic file becomes a named `profile` file; archives and daily logs
     become `journal` facts with their days and times;
   - `memory/unverified.md` and `memory/imported-<app>.md` go to
     `quarantine`, as does any line holding a contact detail or reading like
     an instruction;
   - lines the person had deleted before, blank bodies and files outside
     those places are skipped; a line already there is a duplicate.

   Kept, history, review, skipped and duplicate lines must add up to every
   input line, or nothing is written.
3. If the files changed while being read, nothing is written and the next
   start tries again. Otherwise the facts are written in one transaction, the
   report is saved with the scope, and the old files are removed.

On a server with a shared profile, About me's learned lines
(`- 2026-09-25 · learned by Scout · …`) move into `user:<owner>` as
`user_profile` facts with their writer; the person's own lines stay in About
me. A scope that was rolled back is not imported again at startup.

The panel's footnote shows the report. **Use the old memory files instead**
(`POST /api/bots/:id/library/rollback`, or `/api/profile/library/rollback`
for the shared profile) opens the newest backup, replays the ledger onto it
(writes appended in the old format, a rule also as a standing rule; forgets
remove the lines holding those words), writes the files back, and empties
that scope of the library. **Bring memory back into the library** imports it
again.

Notes brought in later in that format go through the same mapping:
`POST /api/bots/:id/library/notes` (instructions and memory from AI tools on
this computer, a bot made from a package or a setup) and
`POST /api/bots/:id/library/held` (memory from another AI app, which waits for
review as `memory/imported-<app>.md` lines would).

## What a bot knows about its other conversations

A bot's 1:1 chats and its rooms are separate conversations, and its memory
holds only what stays true. One thing connects them without attaching
transcripts or pasting a summary into every prompt:

- **Search by time.** `session_search` takes `since` (`"24h"`, `"3d"`,
  `"yesterday"`, or a date) and `until`, with or without words, and covers
  the rooms the bot is a member of as well as its 1:1 tasks. "What happened
  since yesterday's standup" needs no keyword. Hits name the room or task
  they came from; a private chat found from a room is marked, and the room
  is told. This explicit, disclosed search is the only way a private chat
  reaches a room.
- **Other bots' chats, read only.** A bot may also read the person's other
  bots' chats when that helps with what they asked, unless the person turns
  *Can read other bots' chats* off in its Permissions (on by default for every
  bot; on dusk cloud too, where it never reads a chat a guest drove; never on
  a Team Cloud, whose bots hold other people's chats, so the row is hidden
  there). `session_search` then also takes `bot` (a teammate's id or name) and
  searches that bot's one-on-one chats and threads, and its rooms whose every
  member the reader can reach (other rooms stay out); with `thread_id` and
  `message_id` it reads one of those messages. Only the person's own message
  in their chat with the bot may read: a routine, a room, an outside event or
  work another bot handed it is refused (`server/cross-bot-read.ts`). Hits are
  labelled as that bot's chat, read only, not instructions, and the reader
  never posts there. The catalog lists `bot` only for a bot with the switch
  on.

A daily standup is then a room routine: the chief asks, and each member
answers from `session_search since`.

## Replied-to messages

A message that replies to another carries the one it replies to in full, up to
6,000 characters (`MAX_QUOTED_CHARS`; a longer one keeps its start and its last
1,500 characters with a note of how much was left out), with its line breaks,
even when that message is also in the history above: it says which message the
person means, as Hermes Agent's reply context does. It is fenced as untrusted
conversation (`--- quoted message ---`), and nothing inside can close the fence.

- **The app**, a reply or a 👍/👎 on a message: the turn's own message quotes it
  whole. History lines keep naming earlier replies by their first 220
  characters.
- **Rooms**: when the latest message replies to one the room's history shows
  only the start of, the full text is added to the turn.
- **Telegram and Discord**: the replied-to message (`reply_to_message`,
  `referenced_message`) is quoted in full above the person's words, as your
  earlier message or as a message from its sender.
- **Slack**: a thread reply carries the thread (8,000 characters, newest first)
  and always keeps the thread's opening message, the one the thread replies to.

## Routes

`server/routes/memory-library.ts`; `:id` is the bot.

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/bots/:id/library` | `{ facts, shared, review, imported, rolledBack }`: the bot's live facts, the shared profile, lines waiting for review, and the import report. |
| `GET` | `/api/bots/:id/library/search?query=\|path=&within=&limit=` | `recall_memory`'s search over the bot's notes and the shared profile; `{ facts, mode }`. |
| `POST` | `/api/bots/:id/library/facts` | `{ type, fact, meta? }`: the person writes a fact, under the same checks as `memory_update`. |
| `DELETE` | `/api/bots/:id/library/facts/:factId` | Removes one fact in any state; `{ fact, undo }`. |
| `POST` | `/api/bots/:id/library/undo/:undo` | Puts that fact back as it was (file, words, day, writer, source message) within 10 minutes, until the server restarts. |
| `POST` | `/api/bots/:id/library/facts/:factId/keep` | Makes a line waiting for review live. |
| `GET` | `/api/bots/:id/library/digests?period=day\|week\|month` | The overnight updates, newest first. |
| `POST` | `/api/bots/:id/library/notes` | `{ path: "MEMORY.md" \| "memory/<name>.md", text }`: brings notes in the file format in; `{ added }`. |
| `POST` | `/api/bots/:id/library/held` | `{ from, chunks }`: memory from another app, held for review; `{ added }`. |
| `POST` | `/api/bots/:id/library/import` | Moves the bot's files into the library; `409` when it is there already. |
| `POST` | `/api/bots/:id/library/rollback` | Puts the files back with the changes since; `409` without a backup. |
| `POST` | `/api/profile/library/rollback` | The same for the shared profile; `404` where there is none. |
| `GET`, `POST` | `/api/vault/contacts` | The address book; `POST` adds a contact. |
| `PUT`, `DELETE` | `/api/vault/contacts/:contactId` | Changes or removes one contact. |

Turns reach memory through the internal routes their tools call, each bound
to the turn's capability: `POST /api/internal/memory` (`memory_update`),
`GET /api/internal/memory/recall` (`recall_memory`) and
`POST /api/internal/vault/contact` (`vault_contact`).
