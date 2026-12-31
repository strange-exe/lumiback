"""Gate on the API version, run by the version job of .github/workflows/backend.yml.

Fails a pull request that changes the API (anything under backend/app or backend/migrations)
without raising `version` in backend/pyproject.toml. README "API version" gives the rule the
number follows: an addition raises the middle number, any other change raises the last. The gate
cannot tell an addition from a fix, so it asks only for a higher number of the 1.MINOR.PATCH
shape, and refuses a lower one whatever else changed.

Inputs are files the job writes: the base's and the pull request's pyproject.toml, and the list of
paths the pull request changes (`git diff --name-only`, one per line).

Standard library only: the job installs nothing.
"""

from __future__ import annotations

import argparse
import re
import sys
import tomllib
from pathlib import Path

# Changes here are changes to the running API. Tests, tooling, scripts and the lock file are not.
API_PATHS = ("backend/app/", "backend/migrations/")
SHAPE = re.compile(r"(\d+)\.(\d+)\.(\d+)")


class GateError(Exception):
    """An input the gate cannot read; the job fails with this message."""


def version_of(path: Path, what: str) -> str:
    """`version` from a pyproject.toml's [project] table."""
    try:
        with path.open("rb") as f:
            version = tomllib.load(f).get("project", {}).get("version")
    except (OSError, tomllib.TOMLDecodeError) as err:
        raise GateError(f"{what} pyproject.toml is not readable: {err}") from err
    if not isinstance(version, str):
        raise GateError(f"{what} pyproject.toml has no [project] version")
    return version


def parts(version: str, what: str) -> tuple[int, int, int]:
    match = SHAPE.fullmatch(version)
    if not match:
        raise GateError(f"{what} version {version!r} is not three numbers with dots between them")
    return int(match[1]), int(match[2]), int(match[3])


def api_changes(changed: list[str]) -> list[str]:
    """The changed paths that are part of the running API, sorted."""
    return sorted(p for p in changed if p.startswith(API_PATHS))


def check(base: str, head: str, changed: list[str]) -> tuple[bool, str]:
    """(passes, what to tell the author)."""
    old, new = parts(base, "The base's"), parts(head, "This pull request's")
    if new < old:
        return False, f"The API version went down, from {base} to {head}. It only ever goes up."
    if new > old:
        if new[0] != 1:
            return False, f"The API version {head} must stay 1.MINOR.PATCH (README, API version)."
        # Any higher number passes: 1.61.19 to 1.62.1 is an addition and then a fix in one
        # pull request.
        return True, f"The API version goes from {base} to {head}."
    touched = api_changes(changed)
    if not touched:
        return True, f"No API change, and the API version stays {base}."
    shown = ", ".join(touched[:5]) + (f" and {len(touched) - 5} more" if len(touched) > 5 else "")
    return False, (
        f"This pull request changes the API ({shown}) but the API version is still {base}. "
        "Raise `version` in backend/pyproject.toml (the middle number for an addition, the last "
        "for any other change; README, API version), then run `uv lock` in backend/."
    )


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--base", type=Path, required=True, help="the base's pyproject.toml")
    parser.add_argument("--head", type=Path, required=True, help="this pull request's")
    parser.add_argument("--changed", type=Path, required=True, help="changed paths, one per line")
    parser.add_argument("--summary", type=Path, help="a file to append the result to")
    args = parser.parse_args(argv)
    try:
        try:
            changed = args.changed.read_text(encoding="utf-8").splitlines()
        except OSError as err:
            raise GateError(f"The list of changed paths is not readable: {err}") from err
        base = version_of(args.base, "The base's")
        head = version_of(args.head, "This pull request's")
        passes, message = check(base, head, [p for p in changed if p.strip()])
    except GateError as err:
        print(f"::error::{err}", file=sys.stderr)
        return 1
    if args.summary:
        with args.summary.open("a", encoding="utf-8") as f:
            f.write(f"{message}\n")
    if passes:
        print(message)
        return 0
    print(f"::error::{message}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
