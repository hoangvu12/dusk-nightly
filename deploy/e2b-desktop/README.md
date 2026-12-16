# E2B desktop template

The E2B template a bot's sandbox starts from when its computer is E2B: Ubuntu 24.04 with Docker, sshd and websocat,
2 vCPU and 2 GB of RAM (Chromium crashed in E2B's 0.5 GB `base` template). E2B snapshots the template's running start
command, so each sandbox starts with Docker, sshd and the WebSocket bridge (port 8081 to sshd) already up. dusk bot then
reaches the sandbox over SSH through that bridge, with the traffic access token from E2B's connect call, and runs the
bot's Desktop in Docker there, as on an SSH box.

The owner adds E2B once in Settings > Computers with an API key, which is kept in the vault on Home. A bot set to it in
"Where it works" gets its own sandbox the first time it needs a screen.

Template name: **`dusk-desktop`**, built 2026-12-16. Rebuilding it spends E2B credit and needs the owner's OK.

## Build

Needs Node 20 or later, npm and an E2B API key. Run from the repository root:

```sh
E2B_API_KEY=e2b_... deploy/e2b-desktop/build.sh
```

It installs E2B's SDK in a temporary folder and builds the template named `dusk-desktop` (or `DUSK_E2B_TEMPLATE`).
Rebuilding under the same name replaces it for new sandboxes; existing sandboxes keep what they started from.

## Live test

Creates two sandboxes, runs a Desktop in one, opens a page that sets a login cookie, saves a file, pauses the sandbox,
resumes it and checks both are still there, then kills every sandbox it made. Needs `ssh` and `ssh-keygen` on PATH.

```sh
DUSK_E2B_LIVE=1 E2B_API_KEY=e2b_... pnpm exec vitest run server/e2b-sandboxes.live.test.ts
```
