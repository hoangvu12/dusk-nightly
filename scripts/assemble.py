#!/usr/bin/env python3
"""Assemble dusk nightly: upstream plus patches.toml, rebuilt from scratch.

The `nightly` branch is never updated in place. Every run resets it to
upstream, applies each enabled patch in order with `git am -3`, and stamps a
nightly version. Conflicts resolved once replay from rerere/. A patch that
still doesn't apply stops the run: nothing ships without the whole queue.

    python scripts/assemble.py --src ../dusk-nightly-src
    python scripts/assemble.py --src ../dusk-nightly-src --save-rerere

`--src` is a git checkout dedicated to this script: it is reset and cleaned
(ignored files such as node_modules/ survive).
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tomllib
from pathlib import Path

TOOLS = Path(__file__).resolve().parent.parent
IDENT = ["-c", "user.name=dusk-nightly", "-c", "user.email=dusk-nightly@users.noreply.github.com"]


def git(src: Path, *args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    result = subprocess.run(["git", "-C", str(src), *args], text=True, capture_output=True)
    if check and result.returncode != 0:
        sys.exit(f"git {' '.join(args)} failed:\n{result.stderr.strip()}")
    return result


def out(src: Path, *args: str) -> str:
    return git(src, *args).stdout.strip()


def unresolved(src: Path) -> list[str]:
    return out(src, "diff", "--name-only", "--diff-filter=U").splitlines()


def apply_file(src: Path, patch: Path) -> str | None:
    """`git am -3` one patch file; None on success, else why it failed."""
    result = git(src, *IDENT, "am", "-3", str(patch), check=False)
    if result.returncode == 0:
        return None
    conflicts = unresolved(src)
    # rerere.autoupdate stages every hunk it replays; nothing left means done.
    if not conflicts and git(src, *IDENT, "am", "--continue", check=False).returncode == 0:
        return None
    return f"conflicts in {', '.join(conflicts)}" if conflicts else (result.stderr or result.stdout).strip()


def rr_cache(src: Path) -> Path:
    common = Path(out(src, "rev-parse", "--git-common-dir"))
    return (common if common.is_absolute() else src / common) / "rr-cache"


def stamp_version(src: Path, stamp: str, label: str) -> str:
    package = src / "package.json"
    text = package.read_text(encoding="utf-8")
    found = re.search(r'^  "version": "(\d+)\.(\d+)\.(\d+)(?:-[^"]*)?",$', text, re.M)
    if not found:
        sys.exit("no top-level version in package.json")
    major, minor, patch = (int(part) for part in found.groups())
    # A prerelease of the next patch sorts above the release it was built on.
    version = f"{major}.{minor}.{patch + 1}-{label}.{stamp}"
    text = text[: found.start()] + f'  "version": "{version}",' + text[found.end():]
    package.write_text(text, encoding="utf-8", newline="")
    git(src, "add", "package.json")
    git(src, *IDENT, "commit", "-q", "-m", f"nightly: version {version}")
    return version


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--src", type=Path, required=True, help="dedicated git checkout to assemble in")
    parser.add_argument("--config", type=Path, default=TOOLS / "patches.toml")
    parser.add_argument("--stamp", default=dt.datetime.now(dt.timezone.utc).strftime("%Y%m%d%H%M"))
    parser.add_argument("--report", type=Path, help="write release notes (Markdown) here")
    parser.add_argument("--save-rerere", action="store_true",
                        help="copy conflict resolutions recorded in --src into rerere/ and exit")
    args = parser.parse_args()
    src = args.src.resolve()
    sys.stdout.reconfigure(encoding="utf-8")

    if args.save_rerere:
        shutil.copytree(rr_cache(src), TOOLS / "rerere", dirs_exist_ok=True)
        print(f"saved resolutions to {TOOLS / 'rerere'}; commit them")
        return

    config = tomllib.loads(args.config.read_text(encoding="utf-8"))
    upstream = config["upstream"]
    patches = [p for p in config.get("patch", []) if p.get("enabled", True)]

    for op in ("am", "merge", "rebase", "cherry-pick"):
        git(src, *IDENT, op, "--abort", check=False)
    git(src, "config", "rerere.enabled", "true")
    git(src, "config", "rerere.autoupdate", "true")
    if (TOOLS / "rerere").is_dir():
        shutil.copytree(TOOLS / "rerere", rr_cache(src), dirs_exist_ok=True)

    git(src, "fetch", "--no-tags", "--quiet", f"https://github.com/{upstream['repo']}.git",
        f"+refs/heads/{upstream['branch']}:refs/nightly/upstream")
    base = out(src, "rev-parse", upstream.get("pin") or "refs/nightly/upstream")
    git(src, "checkout", "-q", "-f", "-B", "nightly", base)
    git(src, "clean", "-fdq")

    inputs = [f"upstream {base}"]
    included: list[str] = []
    for patch in patches:
        path = TOOLS / patch["file"]
        failure = apply_file(src, path)
        if failure:
            sys.exit(
                f"patch {patch['name']!r} ({patch['file']}) no longer applies: {failure}\n"
                f"Resolve it in {src} (the `git am` is left in progress), then run with --save-rerere."
            )
        included.append(f"**{patch['name']}** — `{patch['file']}`" + (f": {patch['note']}" if patch.get("note") else ""))
        inputs.append(f"{patch['file']} {hashlib.sha256(path.read_bytes()).hexdigest()}")

    version = stamp_version(src, args.stamp, config["nightly"].get("label", "nightly"))
    fingerprint = hashlib.sha256("\n".join(inputs).encode()).hexdigest()[:16]
    summary = {"version": version, "upstream": base, "head": out(src, "rev-parse", "HEAD"), "fingerprint": fingerprint}

    subject = out(src, "log", "-1", "--format=%s (%cs)", base)
    report = "\n".join([
        f"Upstream: [{upstream['repo']}@{base[:9]}](https://github.com/{upstream['repo']}/commit/{base}) — {subject}",
        "",
        "Personal, noncommercial build under the PolyForm Noncommercial License 1.0.0 (see LICENSE).",
        "",
        "### Patches",
        *(f"- {item}" for item in included or ["none: upstream as is"]),
        "",
        f"<!-- fingerprint: {fingerprint} -->",
    ]) + "\n"

    if args.report:
        args.report.write_text(report, encoding="utf-8")
    if github_output := os.environ.get("GITHUB_OUTPUT"):
        with open(github_output, "a", encoding="utf-8") as sink:
            for key, value in summary.items():
                sink.write(f"{key}={value}\n")
    print(report)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
