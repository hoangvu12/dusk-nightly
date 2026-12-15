#!/usr/bin/env python3
"""Turn the integration branch's commits into the patch queue.

Every commit on --branch since it left upstream becomes one file in patches/,
in order, and patches.toml lists exactly those files. An entry's `note` and
`enabled` survive when a commit keeps its subject.

    python scripts/export-patches.py --src ~/dev/src/duskbot --branch fork/integration
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
import tomllib
from pathlib import Path

TOOLS = Path(__file__).resolve().parent.parent
CONFIG = TOOLS / "patches.toml"
PATCHES = TOOLS / "patches"


def git_raw(src: Path, *args: str) -> str:
    result = subprocess.run(["git", "-C", str(src), *args], text=True, capture_output=True)
    if result.returncode != 0:
        sys.exit(f"git {' '.join(args)} failed:\n{result.stderr.strip()}")
    return result.stdout


def git(src: Path, *args: str) -> str:
    return git_raw(src, *args).strip()


def slug(subject: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", subject.lower()).strip("-")[:60].rstrip("-")


def toml_string(value: str) -> str:
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--src", type=Path, required=True, help="checkout holding the integration branch")
    parser.add_argument("--branch", default="fork/integration")
    parser.add_argument("--upstream", default="origin/main", help="upstream ref the branch was based on")
    args = parser.parse_args()
    src = args.src.resolve()

    text = CONFIG.read_text(encoding="utf-8")
    old = {p["name"]: p for p in tomllib.loads(text).get("patch", [])}
    header = text.split("[[patch]]", 1)[0].rstrip() + "\n"

    base = git(src, "merge-base", args.upstream, args.branch)
    commits = git(src, "rev-list", "--reverse", "--no-merges", f"{base}..{args.branch}").splitlines()

    PATCHES.mkdir(exist_ok=True)
    for stale in PATCHES.glob("*.patch"):
        stale.unlink()
    entries = []
    for index, sha in enumerate(commits, start=1):
        subject = git(src, "log", "-1", "--format=%s", sha)
        name = slug(subject)
        file = f"patches/{index:04d}-{name}.patch"
        patch = git_raw(src, "format-patch", "-1", "--stdout", "--full-index", "--no-signature", sha)
        (TOOLS / file).write_text(patch, encoding="utf-8", newline="\n")
        entry = [f"[[patch]]", f"name = {toml_string(name)}", f"file = {toml_string(file)}"]
        previous = old.get(name, {})
        if previous.get("enabled") is False:
            entry.append("enabled = false")
        if previous.get("note"):
            entry.append(f"note = {toml_string(previous['note'])}")
        entries.append("\n".join(entry))

    CONFIG.write_text(header + "".join(f"\n{e}\n" for e in entries), encoding="utf-8", newline="\n")
    print(f"exported {len(commits)} patches from {args.branch} (base {base[:9]})")


if __name__ == "__main__":
    main()
