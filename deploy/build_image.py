"""Build from a checked, committed product snapshot instead of a working directory."""

from __future__ import annotations

import argparse
import os
import subprocess
import tarfile
from pathlib import Path, PurePosixPath
from tempfile import TemporaryFile
from typing import BinaryIO

ROOT = Path(__file__).resolve().parents[1]
FILES = {
    ".dockerignore",
    "Dockerfile",
    "backend/requirements.txt",
    "frontend/index.html",
    "frontend/package-lock.json",
    "frontend/package.json",
    "frontend/tsconfig.json",
    "frontend/vite.config.ts",
}
TREES = ("backend/app", "frontend/src")
FRONTEND_SUFFIXES = {".ts", ".tsx", ".css", ".svg", ".png", ".webp", ".woff2", ".json"}


def checked_revision() -> str:
    status = subprocess.check_output(
        ["git", "status", "--porcelain=v1", "--untracked-files=no"], cwd=ROOT, text=True
    )
    if status.strip():
        raise RuntimeError("Commit or set aside tracked changes before building.")
    return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()


def allowed_file(path: PurePosixPath) -> bool:
    if path.as_posix() in FILES:
        return True
    if any(part.startswith(".") for part in path.parts):
        return False
    if path.is_relative_to("frontend/src"):
        return path.suffix in FRONTEND_SUFFIXES
    if path.is_relative_to("backend/app"):
        return path.suffix == ".py" or (
            path.parent == PurePosixPath("backend/app/schema") and path.suffix == ".json"
        )
    return False


def validate_archive(snapshot: BinaryIO) -> int:
    snapshot.seek(0)
    seen: set[PurePosixPath] = set()
    with tarfile.open(fileobj=snapshot, mode="r:") as content:
        for member in content:
            path = PurePosixPath(member.name)
            if member.isdir():
                continue
            if not member.isfile() or not allowed_file(path):
                raise RuntimeError(f"Unexpected build input: {path}")
            if path in seen:
                raise RuntimeError(f"Duplicate build input: {path}")
            seen.add(path)
    missing = FILES.difference(path.as_posix() for path in seen)
    if missing:
        raise RuntimeError(f"Build inputs missing: {', '.join(sorted(missing))}")
    snapshot.seek(0)
    return len(seen)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--check", action="store_true", help="Validate the snapshot without running Docker"
    )
    parser.add_argument("--tag", default=os.getenv("WAYFARER_IMAGE") or "wayfarer-twin:local")
    args = parser.parse_args()

    try:
        revision = checked_revision()
        with TemporaryFile() as snapshot:
            subprocess.run(
                ["git", "archive", "--format=tar", revision, "--", *sorted(FILES), *TREES],
                cwd=ROOT,
                check=True,
                stdout=snapshot,
            )
            count = validate_archive(snapshot)
            print(f"Validated {count} product files at {revision[:12]}.", flush=True)
            if not args.check:
                subprocess.run(
                    [
                        "docker",
                        "build",
                        "--build-arg",
                        f"PRODUCT_REVISION={revision}",
                        "--tag",
                        args.tag,
                        "-",
                    ],
                    cwd=ROOT,
                    check=True,
                    stdin=snapshot,
                )
    except (OSError, RuntimeError, subprocess.CalledProcessError, tarfile.TarError) as exc:
        raise SystemExit(f"Image build failed: {exc}") from exc


if __name__ == "__main__":
    main()
