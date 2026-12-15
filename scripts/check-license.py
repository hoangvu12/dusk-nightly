#!/usr/bin/env python3
"""Fail unless every artifact carries the license and its Required Notice lines.

    python scripts/check-license.py --license src/LICENSE dist/duskbot.tgz dist/DuskBot-win.zip unpacked/

An artifact is a .tgz, a .zip or an unpacked directory. It passes when it holds
a file named LICENSE or LICENSE.txt containing the whole license text.
"""

from __future__ import annotations

import argparse
import sys
import tarfile
import zipfile
from pathlib import Path
from typing import Iterator

NAMES = {"LICENSE", "LICENSE.txt"}


def candidates(artifact: Path) -> Iterator[tuple[str, bytes]]:
    if artifact.is_dir():
        for path in artifact.rglob("*"):
            if path.name in NAMES and path.is_file():
                yield str(path), path.read_bytes()
    elif artifact.name.endswith((".tgz", ".tar.gz")):
        with tarfile.open(artifact) as archive:
            for member in archive.getmembers():
                if Path(member.name).name in NAMES and member.isfile():
                    yield member.name, archive.extractfile(member).read()
    elif artifact.suffix == ".zip":
        with zipfile.ZipFile(artifact) as archive:
            for name in archive.namelist():
                if Path(name).name in NAMES:
                    yield name, archive.read(name)
    else:
        sys.exit(f"{artifact}: not a .tgz, .zip or directory")


def normalized(data: bytes) -> str:
    return data.decode("utf-8", errors="replace").replace("\r\n", "\n").strip()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--license", type=Path, required=True, help="the license the artifacts must carry")
    parser.add_argument("artifacts", type=Path, nargs="+")
    args = parser.parse_args()

    license_text = normalized(args.license.read_bytes())
    notices = [line for line in license_text.splitlines() if line.startswith("Required Notice:")]
    if not notices:
        sys.exit(f"{args.license} has no Required Notice line")

    failed = False
    for artifact in args.artifacts:
        found = [name for name, data in candidates(artifact) if normalized(data) == license_text]
        if found:
            print(f"ok   {artifact}: {found[0]}")
        else:
            print(f"FAIL {artifact}: no LICENSE carrying {notices[0]!r}")
            failed = True
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
