# dusk nightly

**Forked from [DuskBotAI/duskbot](https://github.com/DuskBotAI/duskbot)** at
upstream 0.2.48.

A personal, noncommercial fork of dusk bot for one person's own devices.
`main` holds upstream's full history with the fork's changes as ordinary
commits on top. The fork now goes its own way: upstream changes come in only
when picked, with `.github/nightly/merge-upstream.sh`.

dusk bot is licensed under the PolyForm Noncommercial License 1.0.0
([LICENSE](../LICENSE)):

> Required Notice: Copyright 2026 dusk bot. Commercial use requires a separate license: https://dusk.bot/license

Every release carries that file. Use these builds only for personal,
noncommercial purposes.

The `patches` branch holds the earlier setup, where each nightly was
assembled from upstream plus a patch queue. It is kept for its history.

## The fork's own files

- `.github/workflows/nightly.yml`: the nightly. Upstream's workflows are
  left out of this repo: some run on a push to main or on a release, and
  would publish under this repo.
- `.github/actions/nightly-tree`: in each job, puts back upstream's workflow
  files from the upstream commit last merged (upstream's tests read them;
  nothing commits them), stamps the nightly version and installs
  dependencies.
- `.github/nightly/version.py`: the nightly version, upstream `0.2.48` →
  `0.2.49-nightly.YYYYMMDDHHMM`.
- `.github/nightly/merge-upstream.sh`: merges upstream in.
- `.github/nightly/check-license.py`: fails unless an artifact carries
  `LICENSE`.

## Taking upstream's changes

```sh
.github/nightly/merge-upstream.sh            # upstream main
.github/nightly/merge-upstream.sh v0.2.49    # or a release tag
```

It merges, removes any upstream workflow, and commits. On a conflict it
stops with the merge in progress: fix the files, `git add` them, and run it
again. Run the tests on a `check/*` branch before pushing to `main`.

## How a nightly is made

`nightly.yml` runs at 20:00 UTC (03:00 in Vietnam) and on demand (Actions →
nightly → Run workflow; tick *force* to rebuild unchanged code).

1. The version becomes the next patch release's prerelease of upstream's
   version. If the code is unchanged since the last release, the run stops.
2. Upstream's own checks run: locale check, lint, typecheck, every vitest
   file on Linux in 14 shards, the broker and Electron tests, and the
   packaged-server test.
3. In parallel, the Windows installer and portable zip (unsigned), the Linux
   server package (`duskbot-<version>.tgz`) and the Android app are built.
   The server package is installed and started, and each artifact is
   checked for `LICENSE`.
4. Only when every job passed, the prerelease `v<version>` is published,
   with the commits since the last nightly as its notes. The last 14 are kept.
5. The release's `latest.json` is signed with the `DUSK_RELEASE_SIGNING_KEY`
   secret and copied into the `feed` release, which installed apps and
   servers update from.

A run on a `check/*` branch with *publish* off tests without releasing.

## Notes

- GitHub disables scheduled workflows in a repo with no activity for 60 days.
  Any commit here resets that.
- Builds are unsigned, so Windows SmartScreen may warn on the installer.
