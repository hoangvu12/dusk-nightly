# dusk nightly

A personal, noncommercial fork of [dusk bot](https://github.com/DuskBotAI/duskbot),
kept as a patch queue on upstream's `main` and rebuilt every night, for one
person's own devices.

dusk bot is licensed under the PolyForm Noncommercial License 1.0.0
([LICENSE](LICENSE)):

> Required Notice: Copyright 2026 dusk bot. Commercial use requires a separate license: https://dusk.bot/license

Every release carries that file. Use these builds only for personal,
noncommercial purposes.

## What's here

- `patches.toml`: the patch queue, in order.
- `patches/`: one `git format-patch --full-index` file per patch.
- `rerere/`: recorded conflict resolutions, replayed on every run.
- `scripts/assemble.py`: rebuilds the nightly tree from upstream and the queue.
- `scripts/export-patches.py`: turns the integration branch into `patches/`.
- `scripts/check-license.py`: fails unless an artifact carries `LICENSE`.
- `.github/workflows/nightly.yml`: the nightly.

The `nightly` branch is generated. Every run rebuilds it from scratch, so
never base work on it.

## How a nightly is made

`nightly.yml` runs at 20:00 UTC (03:00 in Vietnam) and on demand (Actions →
nightly → Run workflow; tick *force* to rebuild unchanged inputs).

1. `assemble.py` resets the tree to upstream `main` (or `[upstream] pin`)
   and applies each enabled patch with `git am -3`, replaying `rerere/`. A
   patch that still doesn't apply **stops the run** and names the patch.
2. The version becomes the next patch release's prerelease: upstream
   `0.2.46` → `0.2.47-nightly.YYYYMMDDHHMM`. If upstream and the queue are
   unchanged since the last release, the run stops here.
3. Upstream's own checks run on the assembled tree: locale check, lint,
   typecheck, every vitest file on Linux in 16 shards, the broker and
   Electron tests, and the packaged-server test.
4. In parallel, the Windows installer and portable zip are built with
   upstream's `pnpm package:win` (unsigned), and the Linux server package
   (`duskbot-<version>.tgz`, upstream's npm package) is built, installed
   and started. Each artifact is checked for `LICENSE`.
5. Only when every job passed, the prerelease `v<version>` is published with
   the installer, zip, server package, `LICENSE`, `SHA256SUMS` and the
   nightly commits as a git bundle. A red test or a failed patch publishes
   nothing, so the last good release stays the newest. The last 14 are kept.
6. The release's `latest.json` is signed with the `DUSK_RELEASE_SIGNING_KEY`
   secret and copied into the `feed` release. Installed apps and servers
   read `feed/latest.json`, check its signature against the key their build
   pins, and update from the release it names.

With a `NIGHTLY_PUSH_TOKEN` secret (a token with `contents` and `workflows`
write), the generated tree is also pushed to the `nightly` branch, without
upstream's workflows.

## Changing the queue

The patches are made on an integration branch of an upstream checkout
(`fork/integration`), one commit per patch, then exported:

```sh
git clone https://github.com/DuskBotAI/duskbot.git ../duskbot
git -C ../duskbot switch -c fork/integration origin/main
# commit the change on fork/integration
python scripts/export-patches.py --src ../duskbot --branch fork/integration
```

`export-patches.py` rewrites `patches/` and the `[[patch]]` list from the
branch's commits, in order. A `note` or `enabled = false` written in
`patches.toml` stays with its patch while the commit keeps its subject.

- **Add** a patch: commit it on the branch and export.
- **Reorder**: reorder the commits (`git rebase -i origin/main` on the
  branch) and export.
- **Refresh** after upstream moved: `git fetch origin` and
  `git rebase origin/main` on the branch, fix any conflicts there, and
  export. The new files apply on the new upstream without replays.
- **Park** a patch: set `enabled = false` on its entry.

Python 3.11 or newer runs the scripts (`uv run --python 3.12 python ...`
where the system's is older).

## Running the build by hand

Use a checkout dedicated to the script (it resets and cleans it):

```sh
git clone https://github.com/DuskBotAI/duskbot.git ../dusk-nightly-src
python scripts/assemble.py --src ../dusk-nightly-src
cd ../dusk-nightly-src
pnpm install --frozen-lockfile    # Node 24, pnpm 10
pnpm test                          # upstream's suite
pnpm package:win                   # on Windows: release/DuskBot-<version>-setup.exe
pnpm exec vite build && pnpm build:server && \
  node --input-type=module -e "import { packCli } from './scripts/release-assets.ts'; packCli('release', process.argv[1])" "$(node -p "require('./package.json').version")"
```

### When a patch conflicts

1. Run `assemble.py` locally. It stops at the patch that no longer applies
   and leaves its `git am` in progress in `--src`.
2. Resolve the conflict there, `git add` the files and
   `git am --continue`. With `rerere.enabled` (the script sets it) git
   records the resolution.
3. `python scripts/assemble.py --src ../dusk-nightly-src --save-rerere`,
   then commit `rerere/`. Later runs replay it, locally and in CI.

A resolution git can't record (a file deleted on one side) or a bigger
conflict is better fixed by refreshing the patch from the integration branch.

## Notes

- GitHub disables scheduled workflows in a repo with no activity for 60 days.
  Any commit here resets that.
- Builds are unsigned, so Windows SmartScreen may warn on the installer.
