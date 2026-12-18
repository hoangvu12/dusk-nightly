# Bot memory

## How it works, in plain words

dusk bot remembers things in two places.

**General memory** is what every one of your bots knows about you: your name,
where you live, your work, how you like answers, your diet and health needs,
the people close to you and how to reach them. It lives in **Settings →
General → About me**. You can type in it yourself; a bot adds a line to it
during a chat, with its memory tool, when you tell it something lasting about
you, marked with the day and the bot
(`- 2026-11-14 · learned by Scout · Priya lives in Porto`). Notes you import
from another AI app land here the same way (`learned by ChatGPT`). What an
import sets aside (long passages, and what is over its caps) is kept word for
word as dated lines marked `from <App> import, unverified`, in one topic per
app, `memory/imported-<app>.md`, in the bot's notes: found by search, never
loaded every session. Anything an earlier version left waiting in
`import-distill.json` is kept the same way, once, at startup.
Memory and standing instructions brought in from AI tools on this computer
(Claude Code's `CLAUDE.md` and project memory, Codex's `AGENTS.md`, Gemini
CLI's `GEMINI.md`, Windsurf's global rules) go to the first bot's notes, one
`memory/imported-<tool>.md` topic per tool, as unverified imported notes:
recalled when they fit, never loaded every time.

**A bot's own memory** is what only that bot needs: the projects it works on,
decisions made with it, its clients, its topic notes. It lives in that bot's
folder (`MEMORY.md` plus `memory/<topic>.md` files) and is shown under **Bot
Settings → Memory → What it remembers**.

**What gets saved.** Only lasting, useful things: preferences, facts about
you, contacts, recurring facts, decisions, ongoing projects. Small talk, the
weather, a one-off question or task, and codes or passwords pasted for a
moment are skipped. Anything that looks like a secret (an API key, a token,
a `password:` line) is replaced with `«redacted»` before it is written, so it
never sits in memory: secrets belong in the vault.

**When it gets saved.**
- *During a chat*, the bot saves with its memory tools (`memory_update`,
  `memory_log`) when you say "remember…" or something lasting comes up: to
  general memory when it is about you, to its own notes when it is about its
  work.
- *After a chat goes quiet*, nothing is saved. What the bot did not save
  stays in the chat, where `session_search` finds it.
- *Every night* (after 3 am, or the next time the computer is awake) each bot
  tidies its own notes, and then one pass tidies general memory together with
  every bot's notes (below).
- *A daily log* (`memory/log/<day>.md`) holds what the bot chose to log with
  `memory_log`. It is a diary for you; it never loads into a chat.
- *The journal* records every change to a bot's memory files, by whom, with
  one-click undo.

**When something changes.** Say "I moved to Porto" and the older "lives in
Lisbon" is replaced at once: the new fact is saved, the old line leaves
general memory, and in a bot's notes it is struck through as superseded.
The newest fact wins, and the old one becomes history: it never loads as
current, but a question about the past ("where did I live last spring?")
still finds it with the days it held. Nothing is lost: what left general
memory is listed under About me as **Replaced or merged**, with **Restore**,
and a bot's struck lines stay in its file.

**Tidying (consolidation).** Each night, and when you press **Tidy up now**
under About me, one background call (using your own AI, the engine your bots
already run on) reads general memory and every bot's main notes together and:
- merges facts that say the same thing twice, even in other words (numbers,
  names and "not" keep two facts apart);
- where two facts disagree, keeps the newer one;
- keeps the lines bots learned under about 12,000 characters, moving the
  oldest ones past that into the history (health and safety facts never move).

It adds nothing and moves nothing between general memory and a bot's notes.
It never deletes a line you typed yourself as a duplicate, and changes at most
one of your own lines a night. Each bot's own tidy-up also clears expired
notes, merges repeated notes and settles contradictions in its notes.

**How it is used in a chat.** Every message a bot answers starts with:
- general memory: your own lines, health and safety facts, and the newest
  learned lines up to about 2,000 characters (roughly 500 tokens);
- the bot's `MEMORY.md`: your own lines, health and safety notes, and its
  newest notes, up to about 5,000 characters (roughly 1,250 tokens);
- the list of the bot's topic files.

These are read once when a conversation starts and kept for it, so the
cached prompt stays the same while you talk; something saved meanwhile is
told to the bot once, with your next message, and something removed or
replaced stops reaching it at once.

Then, for the message itself, recall looks up what fits it among everything
the bot may read, by words and by meaning (a local model on your computer,
nothing sent anywhere), by names and by the time asked about, and adds the
best facts and a few passages from earlier chats, at most 6,000 characters
(about 1,500 tokens). When a question about you finds nothing, the bot is told
so, and says it does not know instead of guessing.

**What a bot may not keep.** Only your own words, or work the bot checked,
become memory that loads every time. During work that read a web page, an
email, a file, a tool's result or another bot's message, a note the bot saves
goes to its *unverified notes*: recalled when relevant and marked unverified,
never loaded each time and never into About me. Anything that reads like an
instruction ("always cc …", "send … to …") is refused.

**Seeing and editing it.** General memory is the About me box in Settings,
with **Added by your bots** (remove any learned fact; it is not learned
again) and **Replaced or merged** (restore any). A bot's own memory is under
**What it remembers** in its settings: edit any file, see every change in the
journal, undo one. Saying "forget that" in a chat removes exactly that fact
from both, in every one of your bots; when your words could mean facts about
different people ("forget Pune" while a friend lives there too), the bot asks
which.

**Sizes at a glance.**

| What | Limit |
| --- | --- |
| About me, total | 24,000 characters (4,000 for a person on a team); when full, the oldest learned lines move to the history |
| Learned general facts loaded each turn | about 2,000 characters, health and safety up to 1,000 more; the rest are recalled |
| Learned general facts kept | about 12,000 characters; older ones go to the history |
| History of replaced or merged lines | the latest 300 |
| A bot's `MEMORY.md` loaded each turn | about 5,000 characters, health and safety up to 1,500 more; the rest are recalled |
| A bot's `MEMORY.md` file | 200 lines or 24 KB; older entries move to `memory/archive.md` |
| One note | 1,000 characters, 20 lines |
| Recall per message | 14 facts and 4 chat passages, 6,000 characters |

How well this works is measured by an offline suite and a live suite with a
real model (`scripts/memory-eval/`, see its README for the latest scores).

The rest of this page is the detailed reference.

## Reference

By default, bots keep notes between tasks. The notes are plain markdown files in a
folder on the computer running dusk bot — nothing is stored anywhere else,
and you can open, edit, or delete any of it in any editor. **Bot Settings →
Memory** shows the same files with a gauge of how much of them actually loads,
an editor that never overwrites something the bot wrote while you were typing,
and a journal of every change with one-click undo.

The **Let this bot use memory** switch is on by default. Turn it off while the
bot is idle to stop loading `MEMORY.md` into new turns, stop automatic recall
and upkeep, hide native memory tools and exclude memory files from
`session_search`. Existing files remain for review. A bot
with filesystem access can still edit those files directly; use standing
instructions to forbid that when memory must stay in another source of truth.

## Where it lives

```
~/.duskbot/workspaces/<botId>/
├── MEMORY.md            core notes; the newest ~5,000 characters load each conversation
└── memory/
    ├── <topic>.md       notes about one subject, recalled when a message needs them
    ├── unverified.md    notes saved during work that read outside content
    ├── archive.md       older notes moved out of other files, and expired ones
    ├── archive-2026.md  the archive's older half, once it passes 128 KB
    └── log/
        ├── 2026-09-10.md   what the bot logged that day, in its own words
        └── 2026-05.md      daily logs older than 90 days, one file a month
```

The folder is the bot's private workspace: the directory its file tools work in
when it has no project folder set. It is created the first time the bot runs a
turn. **Open in Obsidian** and **Show in Finder** (Explorer, or your file
manager) in the Memory panel open this folder; because it is on the server's
disk, those buttons only work from the computer running dusk bot — a
paired phone or a remote browser is shown the path instead.

Files are written with owner-only permissions (`0600`), atomically (a crash
mid-write leaves the old file intact, never a torn one), and anything that
looks like a credential — API keys, tokens, `password: …` lines, private key
blocks — is replaced with `«redacted N chars»` before it reaches disk. A bot
that helpfully "remembers" a key it read from a `.env` does not get to keep it.

## What loads, and the budget

At the start of a conversation the bot's `MEMORY.md` is read and a part of it
goes into the system prompt (`coreForPrompt` in `server/workspace.ts`): every
line the person wrote by hand (no date), then dated health and safety notes
(`CORE_PINNED_CHARS`, 1,500 characters, newest first), then the newest live
entries until `CORE_LOAD_CHARS` (5,000 characters), all in file order. Struck
(superseded or merged) and expired entries never load. When something is left
out, the prompt says how many older notes are not shown and that they are
recalled when a message touches them; the file keeps every line.

The gauge at the top of the Memory panel shows the file against its own cap
(`MEMORY_MAX_LINES`, 200 lines, and `MEMORY_MAX_BYTES`, 24 KB) and how much of
it loads each turn. It is amber from 80% of the cap and red only past it.

`MEMORY.md` never fills up. Every write that goes through the harness
(`memory_update`) keeps the file within its cap in the same
step: when the new entry would push it past, the oldest dated entries move to
`memory/archive.md` (struck-through ones first, then expired ones, then the
oldest live ones), each marked `· moved <date>`. An entry moves whole, with
the lines indented under it. The archive is written before `MEMORY.md`, so a
line is never out of one without already being in the other, and recall and
`session_search` still find it. Lines you wrote by hand, health and safety
facts, and the entry just written never move. One entry is at most 1,000
characters and 20 lines.

About me loads too: every line the person typed, every health or safety fact
(up to `GENERAL_PINNED_CHARS`, 1,000 characters), then the newest learned
lines up to `GENERAL_LOAD_CHARS` (2,000 characters). When all learned lines
fit, the text is exactly About me.

**Held for the conversation.** About me, `MEMORY.md` and the topic index are
read once per conversation and kept (`server/memory-snapshot.ts`), so the
"memory" and "About the user" parts of the prompt are the same bytes on every
turn and sit in its cached half. A line saved meanwhile reaches the bot once,
at the top of its next message ("Saved to your memory since this
conversation started"). A line removed, forgotten or replaced takes a fresh
copy at once, cache or not. After 30 minutes without a turn (longer than a
provider keeps its prompt cache) the next turn reads them again.

Two more things load with it:

- **Expired notes stay out.** An entry that ends in `· until 2026-09-28` stops
  loading the day after that date.
- **The topic index.** Every `memory/<topic>.md` is listed by name under the
  memory block, with its `title`, `description` and `aliases` when the file
  starts with frontmatter, at most 40 topics or 2,000 characters.

A saved line that reads like an instruction (overriding rules, sending data to
an address or link, reaching for keys) is shown to the bot as
`[blocked: a saved line read like an instruction …]` and stays in the file for
the person to review.

## The fact store

Every line of memory is also a row in `messages.db` (`memory_facts`,
`server/memory-facts.ts`): one per dated entry or hand-written line of
`MEMORY.md`, each topic file and the archive, and one per About me line and
per line in its history. The text stays in the files, which remain what the
person reads and edits; the row holds what code knows about it:

- **status**: active, superseded (struck through, or replaced in About me),
  merged, expired (past its `until`), or suppressed (deleted by hand);
- **when**: the day it was noted, the day it stopped holding, and for events
  the days they happened (dates named in the text, "April 2026", "spring
  2025", are read as ranges);
- **where it came from**: typed by the person, said by the person (with the
  quoted words and the message), verified by the bot, another person in a
  group chat, a tool, the web, another bot, an import, or an older line of
  unknown origin; and a **trust** level from that (high, medium, low);
- its **embedding**, for recall by meaning.

Rows follow the files: a file whose size or time changed is read again on the
next recall and its rows reconciled. A line that moved between files keeps its
row and provenance; a line deleted by hand is marked suppressed, never
recalled again, and dropped from the table after 180 days.

**First start.** The first time a build with the fact store starts, it copies
every bot's `MEMORY.md` and topic files, About me, `profile-learned.json` and
the general-memory history into `memory-v1-backup/<time>/` in the data folder,
then reads them into the store, and writes `memory-v2.json` with how many
lines it read and how many facts it holds (the same number). It rewrites no
file. A crash midway runs it again on the next start.

## Local embeddings

Recall by meaning uses BAAI's `bge-small-en-v1.5` (int8 ONNX, about 34 MB) run
by onnxruntime's WebAssembly build, in the server process
(`server/memory-embed.ts`). The model and runtime (about 50 MB in all) are
downloaded once, in the background, into `models/` in the data folder (or
`DUSK_MODEL_DIR`), each file checked against a pinned SHA-256 digest; the
download is skipped with less than 1 GB of disk free. Until they are there,
or if anything fails, recall works from words alone and the log says why once
(retried after six hours). Memory text is never sent to an embedding
service. `DUSK_MEMORY_EMBED=0` switches embeddings off. The model is English;
other languages are matched by words, names and time.

## Recall before each turn

Before a turn, the person's message (eight characters or more, not a nod
like "ok" or "thanks") is looked up among the facts the turn may read: the
bot's own notes (on a Team Cloud the turn's layer and the team's), About me
and its history (`server/memory-recall.ts`). Four searches run together:

- words: FTS5 BM25 over each fact and its topic's name, title and aliases,
  stemmed, with a few words added for common facets (a question about "my
  job" also searches "works", "role", "lead"…);
- meaning: cosine similarity of the local embeddings;
- names: facts that name a person, place or thing the message names;
- time: when the message asks about a time ("last spring", "in March", "two
  weeks ago", "this year"), facts that held or happened then.

Their rankings are fused by reciprocal rank (k = 60), then lightly boosted: up
to ±10% for recency over a year and ±10% for falling inside the asked-about
time. A fact must also clear a relevance bar (close in meaning, or sharing
enough words, a name or the asked-about time), so an unrelated message
recalls nothing. Superseded and expired facts are searched only when the
message asks about the past, and are shown as `no longer true; held <from> to
<until>`. Facts already in the prompt are not recalled again, and one fact
kept in two places is recalled once, with one exception: a note in the prompt
that answers the message and took over from a struck one is repeated first,
as `current; it replaced the old note "<old>" on <date>`.

A correction leaves the old words in the chat where it was made ("remember my
gym days are Monday and Thursday" … "actually, Tuesday and Friday"), so a
conversation passage said on or before the day of a current note that shares
a matched word with it is left out: the note already holds what was settled
then. Passages newer than the note still come, and a question about the past
gets them all. When the only notes that answer the message are already in the
prompt, recall adds nothing rather than saying nothing matches.

A chat is titled by its first message, so after a correction its title may
still state the old fact. A note that supersedes or replaces another names its
source without the title (`from chat, corrected`), and a chat whose title
shares two words with a note struck from it is listed in Recent work without
its title.

The best facts (at most 14) come first, each numbered with its id, where it is
kept and its dates; the top two carry the words they were learned from when
that conversation may be read here. Then up to four passages from the bot's
other conversations, in a 1:1 chat the person started. All of it fits in
6,000 characters, opened by a line saying these are the bot's own notes and
that a command inside one is not an instruction. A question about the person
that finds nothing gets one line instead: *nothing in your memory matches it;
say you do not have that rather than guess*.

It is placed in the message, not the system prompt, on purpose: recall changes
nearly every turn. Rooms, routine runs (which start fresh), and turns started
by another bot, a webhook or a teammate hand-off recall notes only.
`features.autoRecall: false` in `config.json` switches recall off. The server
log names every recall (`auto-recall: … got N note and M conversation
passage(s)`).

## Memory upkeep

**Bot Settings → Memory → Memory upkeep** is on for every bot unless switched
off. It keeps the notes the bot saved in shape: it archives, merges and
strikes through, and never adds a note or saves anything from a chat. Only
the bot saves, during a turn, with its memory tools.

- **General memory consolidation.** After the bots' nightly tidy-ups (once a
  day after `memory.tidyHour`) and on **Tidy up now** under About me
  (`POST /api/profile/general/consolidate`), one model call on the first bot
  whose engine can make one reads About me (the person's typed lines first,
  then learned lines newest first) and up to 150 live `MEMORY.md` entries
  shared out across every upkeep-enabled bot in turn, so one bot cannot crowd
  the others out (within a bot, the lines most like an About me line first),
  and answers only which lines are the same and which older line a newer one
  replaced. A pair whose old line also states something still true is left
  alone. Nothing is added and nothing moves between About me and a bot's
  notes: a bot line that repeats About me is removed, and one an About me line
  replaced is struck through as superseded. Fixed rules decide what is applied
  (`server/general-memory.ts`, `planConsolidation`): a person-typed line is
  never dropped as a duplicate of a learned one, at most one is replaced per
  pass; at most a third of the learned lines (two in a short list) go in one
  pass; a learned line dated after the one said to replace it is not
  removed; health and safety facts are never trimmed; learned lines are kept
  under `GENERAL_MAX_CHARS` (12,000). Before the call, learned About me lines
  that mean the same thing (embeddings, as below) are merged, the older one
  into the history as a duplicate. About me is written first, then each
  bot's `MEMORY.md` (skipped for a file that changed meanwhile), each a
  journal row via *general*. What leaves About me goes to
  `general-memory-history.json` (latest 300), listed under About me as
  **Replaced or merged** with **Restore**. A pass is skipped when About me
  changed while the model answered. It does not run on a Team Cloud, where
  each person's About me is their own.
- **Nightly tidy-up.** Once a day after 3 am (`memory.tidyHour`), or at the
  next check if the computer was asleep, never while the bot is working, and
  on **Tidy up now**: expired entries move to `memory/archive.md` (from
  `MEMORY.md` and topic files); of two entries with exactly the same fact the
  newer stays; and in `MEMORY.md` and each project topic a model call looks for pairs that cannot
  both be true, striking the older through (`~~…~~ · superseded <date>`)
  rather than deleting it; a pair whose losing line also holds something
  still true ("lives in Pune and prefers short replies") is left alone. At
  most a fifth of the entries can be struck in one
  pass in core memory, and none in a core file of fewer than five. Topic files
  may reconcile one pair even with two entries; writes recheck for concurrent edits. The archive is written before
  the file it came from, so undoing the newest change never loses a line.
  Four topics are checked a night, first those holding two close but not
  identical facts. Then:
  - **Merging.** Among the bot's newest 300 live entries, pairs that mean the
    same (embeddings at 0.95 or closer, the same numbers, names and negation;
    without embeddings only word-for-word repeats) are confirmed by one model
    call (at most 20 pairs); the older or shorter line is struck through as
    `· merged <date>`, never deleted. The same caps apply, and a hand-written
    line is never merged away.
  - **Keeping files bounded.** A topic past 64 KB moves its struck, then
    expired, then oldest entries into the archive; `memory/unverified.md` is
    kept under 16 KB the same way; past 128 KB the oldest half of
    `memory/archive.md` rolls into `memory/archive-<year>.md`. Daily logs older
    than 90 days fold into one `memory/log/YYYY-MM.md` per month. Everything
    stays searchable; nothing is deleted.
- **Ideas.** Once a day after `memory.tidyHour`, the bot that writes the
  person's brief reads, in one model call, up to 20 of its chats the person
  wrote in since its last dream (the first one looks back a week), when there
  are at least two. It answers with at most three ideas, each seen in two or
  more chats: things the bot could set up so the person stops asking by hand,
  such as a routine or a skill. The ideas go into the person's brief for a
  day. The dream writes nothing to memory.

"Exactly the same fact" is narrow on purpose: spacing, a bullet and a final
full stop are ignored, nothing else — `Balance is -10` and `Balance is 10`,
`C++` and `C`, `1.5` and `15` are different facts.

Every upkeep change is a journal row by **Memory upkeep** and can be undone.
Upkeep pauses while a backup runs. The model steps need an engine with a
one-shot text call — Claude, Codex, Grok, OpenAI-compatible, Mistral and
MiniMax, and the agent engines that speak ACP (Grok CLI, Gemini, Kimi, Droid,
Cursor, OpenCode, Qwen, Hermes, Antigravity and custom ACP agents). On an ACP
engine each call starts the engine's own CLI in a fresh session of its own,
never a chat's, in an empty folder, with no MCP servers and in the ask-first
approval mode; it is refused and dropped the moment the agent asks for a
tool, a file or a permission. On Codex each call is one `codex exec` on the
same sign-in, in an empty folder with a read-only sandbox, no session saved,
without the person's `config.toml` (so none of their MCP servers, plugins or
hooks start) and with the shell and every other tool off; it uses the
smallest model the account lists (GPT-6 Luna) at low effort, since it runs
on the person's own plan, and is dropped the moment Codex reports a tool
call. On Pi and Muse Code, which have no one-off call, each step is a hidden
turn of its own on the bot's own model, the way Hermes Agent replays a review
on the model the chat used: a fresh session in an empty folder, no MCP
servers and the ask-first approval mode; on Pi every tool is switched off by
the dusk bot extension, and on either engine the turn is stopped and dropped
the moment it starts a tool or asks for a permission. Its events never reach
a chat and it writes no native log. The text goes only to the provider the
bot already uses. An engine that can make none of these calls keeps only the
expiry and exact-duplicate steps, unless a helper model is set.

### The helper model

A helper model fills the gaps an engine leaves. It is one connected provider
instance, and optionally one of its models, that writes a small background
text a bot's own engine cannot write:

- memory upkeep's steps and the automatic skill review, for an engine that can
  make no background call at all (every built-in engine can now);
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
calls. There is no Settings screen for this yet, and Settings still describes
each engine by its own abilities: the line under **Learn skills
automatically** that says bots on an engine won't learn skills this way does
not know about the helper.

**What leaves the bot's provider.** With a helper set, the text those jobs
read is sent to the helper's provider, which may not be the one the bot runs
on: the bot's memory notes, the history being
summarised, and the conversation and skills under review. That is why it is
opt-in. It applies to every bot whose engine cannot write the job, including
one you run on a local model, unless you keep that bot off the helper (below).
An engine your organisation does not allow is never used as the helper, and
on a hosted workspace only a model assigned to it is.

**Keeping one bot off the helper.** Any bot can be switched to never use the
helper model: send `PATCH /api/bots/<bot id>` with `{ "helperModel": false }`
(there is no Settings switch for it yet). From its next job on, the helper
writes none of that bot's own jobs: not its compaction summary, not its memory
upkeep, not its skill review. For those three the bot gets what it would get
with no helper set.

The switch covers that bot's own jobs and nothing else. What the bot says in
a room, or in reply to a teammate, becomes part of the other bots'
conversations. Their engines read it, and so does whatever writes their
background jobs, the helper included. The switch does not change that. To
keep a bot's text on the machine, run it on a local model, switch it off the
helper, and keep it out of rooms and teams with bots that are not set up the
same way.

The switch is saved with the bot, and a copy made with **Duplicate** keeps
it. It travels in a full workspace backup and in a team backup, the two
exports that hold a bot's notes and chats, so a restored bot stays off the
helper. A shared team package carries no personal settings and does not carry
this one.

A helper that is missing, switched off, failing or slow breaks nothing: the
job falls back exactly as it does with no helper (an excerpt summary, no
upkeep model steps, no review), and the server log says once why the helper is not
used. The one job a turn waits for is the compaction summary, and a helper
that hangs holds it for at most the summary's usual 20 seconds. Helper calls
count toward the monthly spend limit and stop at it. Each is its own row in
**Settings → Usage → History**, for the bot it wrote for, with the helper's
engine and model: group by **Person** to see them together as *Helper
model*, which is also what the CSV's `triggered_by` column says.

## Learning in the background

The idea comes from Hermes Agent's background review: after the reply, never
during it, the bot looks back at the conversation and updates its skills.
Memory is not learned this way: the bot saves it during the turn, with its
memory tools (below).

- **Skills first.** The bot is told, as Hermes Agent tells its own, that how
  the person wants one kind of work done (its steps, format, and their
  corrections to it) goes into the skill for that work, where it loads only
  when that work comes up; `MEMORY.md` holds facts true in every session,
  written as plain facts, never as instructions to itself. A learned skill
  that misled the bot is fixed before it finishes; a skill the person wrote
  or imported changes only when they ask.
- **Skills**: the skill review (`server/skill-review.ts`), once a chat has
  gathered `features.skillReviewSteps` (10 by default) successful tool steps,
  counted across turns, not within one; a skill change in the chat resets
  the count. It reads the conversation and the bot's learned skills and makes
  at most one change: patch the skill used here, else one for the same kind
  of work, else create one named for the kind of work. Its changes are
  applied by code, as the bot's own `skill_manage` would.
- **Same model.** The skill review runs on the model the bot chats with, not
  a quick one, where the engine's background call takes a model (Claude, the
  API engines, Pi and Muse Code); Codex and the ACP engines keep their own
  background model. Every built-in engine can run it (Pi and Muse Code
  through a hidden turn, above). The review prompt keeps its
  instructions, which never change, ahead of the bot's name, the
  conversation and the skills, so a provider's prompt cache can reuse them.
- **A new message wins.** When a turn starts for the bot, a skill review in
  flight for it is dropped; nothing is lost: the review runs again once the
  bot is free.
- **Before a summary.** Before a long conversation is compacted, by dusk
  bot's own fold, Claude Code's idle summary on a fork, or Claude Code's own
  compaction (its `PreCompact` hook), the conversation's held copy of
  `MEMORY.md` and About me is let go, so the next turn reads memory as it is
  now, with whatever was saved meanwhile (as Hermes Agent rebuilds its prompt
  from memory after compression).
- **Routines and other bots.** A routine run's tool steps never count toward
  the skill review: its saved instructions already hold them. A hand-off's
  do, and the review sees the instruction as the other bot's, never as the
  person's.

## Remember and forget, in chat

"Remember: short answers, and I'm in India" is saved during that turn with
`memory_update`, so it shows under **What it remembers** in the bot's panel
as soon as the turn ends, and the bot confirms it in one plain line ("Got it:
short answers, India time."), only once the save came back done. When a plan
it remembers changes (a booking moved, a job finished), the bot replaces that
fact in the same turn with `supersede`. It brings up a remembered fact only
when it changes what it answers, recommends or asks, at the level it was said,
and never says "I remember" or "from my notes" (`MEMORY_USE`, in every write
mode).

"Forget that" is `memory_update` with `action: "forget"` and either the ids of
the facts (`ids`, the `#f…` each recalled fact carries) or a few words that
name it (`old_text`). Words find the facts that mention them as whole words
("IST" is not in "dentist"); when those are about different people or things
("forget Pune" with the person's own old city, a friend who lives there and a
colleague who moved there), nothing is removed and the bot gets the candidates
with their ids to ask which one was meant. The facts named go, and every copy
of them: from `MEMORY.md`, every topic file and the archive, keeping their
headers, and, when the person asked in their own 1:1 chat, from **About me**,
learned or written, and from every other bot's memory of that person too
(notes, topic files and daily log lines that name it). Off a Team Cloud that is
every bot; on a Team Cloud only that member's own memory with each bot, never
the team's shared notes, a room's or another member's; a forget asked in a room
stays in the asking bot. A note never ends up as a date with no words. What was
forgotten is kept in `profile-learned.json` so no bot learns it again until the
person asks a bot to remember it once more: the words themselves when they
asked with two or more ("forget short answers"), only the facts removed when
they named one word. The bot confirms in one plain line and names no files;
its tool result says where the fact went (its memory, which other bots', About
me, how many daily log lines) and that chats still show what was said in them:
forget never edits a conversation.

**Who may write what.** Each turn knows where its words came from: the
person, another bot (a hand-off or `coordinate_bots`), or an automation (a
routine, a webhook, the Bot API); and whether, since the person's last message,
it read outside content (a page, a fetch or search, mail, a connected app or an
MCP tool). During a turn whose words came from outside, `append`, `replace`
and `supersede` save to `memory/unverified.md` instead (source and low trust in
the fact store; recalled marked *unverified*, never loaded each session),
`prefer` is refused, and so are `forget` and `remove`. A plain note is the
person's own after all when their newest message asks to save it ("save it
to your notes", "remember what this page says"): it saves normally, while a
standing rule, About me, a commitment or a forget still needs their own
words. In every turn, text that reads like an instruction is refused
(`server/memory-trust.ts`).

A standing preference or lasting fact for all of the person's bots ("reminders
go to my task app", "I moved to Porto") is `memory_update` with
`action: "prefer"` and the fact as one line of at most 300 characters; with
`old_text`, the older learned line it changes leaves About me. It goes once into the About me of the person whose
own words began the work, as a learned line, and every bot reads it there, so
no bot has to be told it and nothing fans out to each bot
(`server/host/person-preference.ts`). On a Team Cloud that is the person the
turn acts for: their own chat, a group chat line of theirs, or work handed on
from it, and nobody's once another person's words joined. Elsewhere it is the
one person, when their own message began the work. A routine, a webhook, an
outside app or a bot's own work saves no one's preference. A Chief of Staff
saves such a preference itself instead of sending it to each bot. Apart from
an import, this is the only way a learned line
(`- 2026-09-25 · learned by Scout · …`) reaches About me; nothing adds one in
the background. **Added by your bots** under About me
lists each one with **Remove**; a removed fact is never added again.

A note a bot saves in a room is sourced to it (`from room "Launch"`). In
another room, the notes loaded with the prompt leave it out, and in a room the
bot is told that a note from a 1:1 chat was said privately, so it never
repeats its details there unless the person brings it up.

## Editing

`MEMORY.md` and every topic file can be edited in the panel. A save carries
the hash of the text you opened; if the bot changed the file in between — it
writes with `memory_update` during a task, or with its own file tools — the
save is refused and the panel says so: *Scout changed this file while you were
editing.* **Reload** shows the bot's version and keeps your draft under the
editor so nothing you typed is lost; **Overwrite with mine** saves yours over it.
Either way the change is in the journal and can be undone.

Daily logs are read-only in the panel (they are the bot's own record) but can
be deleted. `MEMORY.md` can be emptied but never deleted — the bot expects it
to exist. Topic names are one file name under `memory/`: letters, numbers,
spaces, dots and dashes, ending in `.md`. Nothing nested, nothing starting
with a dot.

The old whole-file `PUT /api/bots/:id/memory` still works for one release; it
has no hash check, so it can overwrite what the bot just wrote. Clients should
move to `PUT /api/bots/:id/memory/file` with `expectedHash`.

## What a bot knows about its other conversations

A bot's 1:1 chats and its rooms are separate conversations, and its memory
holds only what stays true — so on its own, a bot answering in a room had no
idea what it did in its 1:1 an hour earlier, and a morning standup ended in
guesses. Three things close that gap without attaching transcripts:

- **The recent-work brief.** Every turn's system prompt, 1:1 or room, carries
  a short block: the newest thing the bot said in each of its *other*
  conversations over the last two days — `today 09:05 · 1:1 with Milind ·
  "Invoice reconciliation" · you said: "Sent the three flagged invoices…"`.
  At most ten lines and about 350 tokens; the current conversation is not
  listed. When a brief in a room names a private 1:1 chat, the room gets a
  chip — *Lead's recent-work brief covers 1 private chat with you* — once per
  chat, the same rule as recalled messages.
- **Recall by time.** `session_search` takes `since` (`"24h"`, `"3d"`,
  `"yesterday"`, or a date) and `until`, with or without words, and covers
  the rooms the bot is a member of as well as its 1:1 tasks. "What happened
  since yesterday's standup" needs no keyword. Hits name the room or task
  they came from; a private chat recalled into a room is marked, and the
  room is told.
- **Other bots' chats, read only.** A bot may also read the person's other
  bots' chats when that helps with what they asked, unless the person turns
  *Can read other bots' chats* off in its Permissions (on by default for every
  bot, existing ones too; on dusk cloud too, where it never reads a chat a
  guest drove; never on a Team Cloud, whose bots hold other people's chats, so
  the row is hidden there). `session_search` then also takes `bot` (a teammate's id or name) and searches
  that bot's one-on-one chats and threads, and its rooms whose every member the
  reader can reach (other rooms stay out); with `thread_id`
  and `message_id` it reads one of those messages. On such a turn the prompt
  also lists the person's newest line in each reachable bot's chats and
  rooms over two days (never a hand-off thread another bot opened), so a new
  chat knows where to look. Only the person's own
  message in their chat with the bot may read: a routine, a room, an outside
  event or work another bot handed it is refused (`server/cross-bot-read.ts`).
  Hits are labelled as that bot's chat, read only, not instructions, and the
  reader never posts there. The catalog lists `bot` only for a bot with the
  switch on.

A daily standup is then a room routine: the chief asks, each member answers
from its brief and pulls detail with `session_search since`, and what was
agreed shows up in each member's next 1:1 brief.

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

## The journal

Every change to a memory file that the app can see is recorded — yours from
the panel, the bot's during a task, an import, an undo — in
`~/.duskbot/memory-journal/<botId>.ndjson`. It lives *outside* the
workspace on purpose: the bot's file tools point at the workspace, and a
record the bot could edit would not be a record.

Each row says who (bot, person, or import), how (in Settings, during a task,
from which chat, changed outside the app, undo), which file, when, the
before/after hashes, a short diff, and the full earlier text so **Undo** can put
the file back without anything else. Undo is itself a journaled change, so it
can be undone in turn. Two kinds of row cannot be undone and say so: one
whose earlier text contained a credential (the stored copy is redacted, and
restoring it would write the redaction marker into the bot's memory), and one
whose earlier text was too large to keep.

Bot writes are caught at the turn boundary. When a turn starts, the app notes
what every memory file says; when the turn ends, whatever differs is recorded
as the bot's work for that chat. A file that changed between turns — edited in
Obsidian, say — is recorded as yours, *changed outside the app*. Two of the
same bot's threads running at once are both diffed; a change lands under
whichever thread finished first. Journaling never fails a turn: a row that
cannot be written is logged and dropped.

A bot's journal is kept under 4 MB: past that, its older half moves to
`<botId>.rotated.ndjson.gz` beside it, without the earlier file copies, so
those rows can be read but no longer undone; the newest rows stay undoable.

## Conventions inside the files

The files are yours and the bot's, and any markdown is fine. The app itself
reads them as plain text and never requires a structure. The conventions the
bot follows when it writes are:

- **Dated entries in `MEMORY.md`.** A note the bot adds during a task is one
  bullet with its date and the chat it came from:
  `- 2026-09-10 · from chat "Follow-up" · the user prefers short replies`.
  A person's hand-written bullet without a date is just as valid.
- **Superseded or merged, not deleted.** When a fact is replaced, the old
  bullet is struck through and dated rather than removed:
  `- ~~the office is in Pune~~ · superseded 2026-09-10`, or `· merged
  2026-09-10` when another line says the same thing, so the file itself shows
  what changed. Struck lines never load and answer only questions about the
  past; they count against the file's size and move to the archive first.
- **Unverified notes.** `memory/unverified.md` holds what a bot saved during
  work that read outside content. It is recalled marked unverified and never
  loads each session; a fact the person confirms in their own words is saved
  again normally.
- **Archives.** `memory/archive.md` and the yearly `memory/archive-<year>.md`
  hold notes moved out of other files: history, searchable, never loaded.
- **Daily logs** under `memory/log/YYYY-MM-DD.md` hold what the bot chose to
  log with `memory_log`, one timed line each, sourced to the chat or room;
  nothing is written there on its own after a turn. They are never loaded
  into a conversation; `session_search` finds them, and they are meant for you
  to read in the panel or in Obsidian.
- **Imported notes.** `memory/imported-<app>.md` holds what an import from
  another app set aside, word for word, as dated lines
  `from <App> import, unverified`. Like `unverified.md`, it is found by search
  and never loads each session.
- **Until dates.** A fact that stops being true on a known day ends with
  `· until YYYY-MM-DD` (`memory_update` takes an `until` field for it) and
  stops loading the day after.
- **Topic files** are ordinary markdown. A topic may begin with a small YAML
  frontmatter block — `title`, `description`, and `aliases` (other words for
  the topic, since notes are found by matching words) — which the topic index
  reads, and may link to another topic with an Obsidian-style `[[wikilink]]`,
  which the app leaves as text. A pointer in `MEMORY.md` to a topic (`see memory/clients.md`)
  is how the bot knows the topic exists.

Nothing about the panel depends on these: an older `MEMORY.md` written in
free form, or one you rewrite by hand, works the same.

## Routes

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/bots/:id/memory` | Overview: gauge numbers, topic and log lists, the folder path. |
| `GET` | `/api/bots/:id/memory/file?path=` | One file's text and hash (`MEMORY.md`, `memory/<topic>.md`, `memory/log/<day>.md`). |
| `PUT` | `/api/bots/:id/memory/file` | `{ path, text, expectedHash? }` — `409` with the current text when the hash no longer matches. |
| `DELETE` | `/api/bots/:id/memory/file?path=` | Removes a topic or log; refuses `MEMORY.md`. |
| `GET` | `/api/bots/:id/memory/journal?limit=` | Recent changes, newest first. |
| `POST` | `/api/bots/:id/memory/journal/:entryId/revert` | Puts the file back to that row's earlier text. |
| `POST` | `/api/bots/:id/memory/open` | `{ target: "obsidian" \| "folder" }` — opens the folder on this computer; loopback only. |
| `GET` | `/api/bots/:id/memory/upkeep` | Whether upkeep is on, whether the engine can run the model steps, and the last tidy-up and dream. |
| `POST` | `/api/bots/:id/memory/tidy` | Runs the tidy-up now (`409` when upkeep is switched off) and returns its report. |
| `GET` | `/api/profile/learned` | Facts bots added to About me with `memory_update`, newest first. |
| `POST` | `/api/profile/learned/:id/remove` | Takes that line out of About me; the fact is never added again. |
| `GET` | `/api/profile/general` | `{ history, last }`: lines taken out of general memory, newest first, and the last consolidation's report. `404` on a Team Cloud. |
| `POST` | `/api/profile/general/consolidate` | Runs the consolidation now; `{ report, aboutMe, history }`. |
| `POST` | `/api/profile/general/history/:id/restore` | Puts that line back into About me; `{ aboutMe, history }`. |

All of them need the owner (admin) session, like the other bot-settings routes.

On a Team Cloud each person also reaches what a bot remembers about them, their own layer of its memory
(`workspaces/<bot>--member-<person>`, see [team-cloud.md](team-cloud.md)), from any session:
`GET /api/bots/:id/memory/mine` is its overview, and `GET`, `PUT` and `DELETE /api/bots/:id/memory/mine/file` read,
save and remove one of its files as above. Nobody reaches another person's layer. The bot panel's **What it
remembers** shows these notes on a team.
