---
name: winuse
description: "Work on the person's own Windows PC with the winuse command line: their desktop apps, their windows and their own browser (Chrome, Edge or another Chromium browser) with their logins. Use for opening, reading, clicking or filling in anything on this PC's screen or in their browser."
---

# winuse

winuse reads a window as a text tree and acts on it, on the person's real
desktop while they use it. Run it with your own shell tool; never type
commands into a terminal window on their screen.

Before your first winuse command in a conversation, read the full skill from
the installed binary, which always matches its version:

```
winuse skill
```

It lists topics; read `winuse skill browser` and `winuse skill tabs` before
any browser work. If `winuse` is not found, use the full path the Surface
section gives. If there is none, winuse is not installed: tell the person, and
give them the install command from the Surface section instead of failing.

Rules that always hold:

- In the person's browser, open a tab of your own (`winuse tab new <window>
  <url>`), work in `<window>:<tab>`, and close it with `winuse tab close`
  when you are done. Never switch or use their tabs.
- The physical Esc key is the person's stop. A command that exits with code
  130 was stopped by them: send no more winuse commands for this task, say
  what you were doing and where it stands, and ask how to go on.
- Leave the person's windows as you found them: close only what you opened,
  and change no browser or system settings.
- Logins, password prompts, CAPTCHAs, payments and messages to other people
  are the person's to do or approve.
