#!/usr/bin/env python3
"""The nightly version in package.json.

    python3 .github/nightly/version.py --next 202612190342   # prints 0.2.49-nightly.202612190342 on upstream 0.2.48
    python3 .github/nightly/version.py --set 0.2.49-nightly.202612190342
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

PACKAGE = Path("package.json")
VERSION_LINE = re.compile(r'^  "version": "(\d+)\.(\d+)\.(\d+)(?:-[^"]*)?",$', re.M)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--next", metavar="STAMP", help="print the next patch release's nightly prerelease for this stamp")
    mode.add_argument("--set", metavar="VERSION", help="write this version into package.json")
    args = parser.parse_args()

    text = PACKAGE.read_text(encoding="utf-8")
    found = VERSION_LINE.search(text)
    if not found:
        sys.exit("no top-level version in package.json")
    if args.next:
        major, minor, patch = (int(part) for part in found.groups())
        print(f"{major}.{minor}.{patch + 1}-nightly.{args.next}")
        return
    PACKAGE.write_text(text[: found.start()] + f'  "version": "{args.set}",' + text[found.end():], encoding="utf-8")


if __name__ == "__main__":
    main()
