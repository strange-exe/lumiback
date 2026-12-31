"""Pull request check for the Android runtime fingerprint, run by .github/workflows/mobile.yml.

builds   an apps/mobile checkout -> its NATIVE_BUILDS as JSON (runtime -> build number)
compare  the base's and the pull request's fingerprint and NATIVE_BUILDS -> pass, or fail when
         the fingerprint moved and no new build was listed

A change that moves the fingerprint cannot reach installed apps over the air: they need a new APK.
This repo declares a new build by adding its runtime to NATIVE_BUILDS, so a move without a new
entry there is a native change nobody meant to make.

Both fingerprints are made without google-services.json (a pull request never gets the release
environment's secrets), so neither is a real runtime. They only say whether the inputs moved.

Standard library only: it runs on the runner without installing anything.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import sys
from pathlib import Path


class GateError(Exception):
    """An input the check cannot read; the job fails with this message."""


def native_builds(mobile: Path) -> dict[str, int]:
    """NATIVE_BUILDS of one checkout, read by that checkout's own release script."""
    script = mobile / "scripts/release/android_release.py"
    spec = importlib.util.spec_from_file_location("android_release", script)
    if spec is None or spec.loader is None or not script.is_file():
        raise GateError(f"{script} not found")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module  # dataclasses and typing look the module up by name
    spec.loader.exec_module(module)
    try:
        return module.native_builds(mobile)
    except module.ReleaseError as err:
        raise GateError(str(err)) from err


def _source_key(source: dict) -> str:
    return str(source.get("filePath") or source.get("id") or "?")


def changed_sources(base: dict, head: dict) -> list[str]:
    """One line per fingerprint input that was added, removed or changed, sorted by name."""
    before = {_source_key(s): s for s in base.get("sources", [])}
    after = {_source_key(s): s for s in head.get("sources", [])}
    lines = []
    for key in sorted(before.keys() | after.keys()):
        old, new = before.get(key), after.get(key)
        if old is not None and new is not None and old.get("hash") == new.get("hash"):
            continue
        op = "added" if old is None else "removed" if new is None else "changed"
        reasons = ", ".join((new or old).get("reasons", []))
        lines.append(f"{op}: {key}" + (f" ({reasons})" if reasons else ""))
    return lines


def compare(
    base: dict, head: dict, base_builds: dict[str, int], head_builds: dict[str, int]
) -> tuple[bool, str, list[str]]:
    """(passes, message, changed inputs). Passes when the fingerprint did not move, or when it
    moved and the pull request lists a runtime that the base did not."""
    for name, fingerprint in (("base", base), ("pull request", head)):
        if not isinstance(fingerprint.get("hash"), str) or not fingerprint["hash"]:
            raise GateError(f"The {name}'s fingerprint has no hash")
    if base["hash"] == head["hash"]:
        return True, "The native fingerprint did not move: this change can ship over the air.", []
    changed = changed_sources(base, head)
    added = sorted(set(head_builds) - set(base_builds))
    if added:
        listed = ", ".join(f"build {head_builds[runtime]}" for runtime in added)
        return (
            True,
            f"The native fingerprint moved and NATIVE_BUILDS lists a new build ({listed}): "
            "installed apps get this change with the new APK, not over the air.",
            changed,
        )
    return (
        False,
        "The native fingerprint moved, but NATIVE_BUILDS (apps/mobile/src/updates/changelog.ts) "
        "lists no new build. Installed apps could not receive an update from this change. Undo "
        "the native change, or add the new runtime with its 'Install build N:' changelog entry.",
        changed,
    )


def summary(message: str, changed: list[str]) -> str:
    """The job summary for a fingerprint that moved, in Markdown."""
    lines = ["### The native fingerprint moved", "", message, ""]
    if changed:
        lines += ["Inputs that differ from the base:", ""]
        lines += [f"- `{line}`" for line in changed]
    else:
        lines += ["No single input differs: compare the two fingerprint files."]
    lines += [
        "",
        "These fingerprints are made without `google-services.json`, so neither is the runtime "
        "of a real build.",
    ]
    return "\n".join(lines) + "\n"


def _load(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as err:
        raise GateError(f"{path.name} is not readable JSON: {err}") from err
    if not isinstance(data, dict):
        raise GateError(f"{path.name} is not a JSON object")
    return data


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("builds")
    b.add_argument("--mobile", type=Path, default=Path("."))
    c = sub.add_parser("compare")
    c.add_argument("--base", type=Path, required=True, help="fingerprint:generate output, base")
    c.add_argument("--head", type=Path, required=True, help="the same for the pull request")
    c.add_argument("--base-builds", type=Path, required=True, help="`builds` output, base")
    c.add_argument("--head-builds", type=Path, required=True, help="the same for the pull request")
    c.add_argument("--summary", type=Path, help="file to append the job summary to")
    args = parser.parse_args(argv)
    try:
        if args.cmd == "builds":
            print(json.dumps(native_builds(args.mobile), sort_keys=True))
            return 0
        base, head = _load(args.base), _load(args.head)
        passes, message, changed = compare(
            base, head, _load(args.base_builds), _load(args.head_builds)
        )
    except GateError as err:
        print(f"::error::{err}", file=sys.stderr)
        return 1
    if base["hash"] == head["hash"]:
        print(message)
        return 0
    for line in changed:
        print(line)
    if args.summary:
        with args.summary.open("a", encoding="utf-8") as out:
            out.write(summary(message, changed))
    print(f"::{'notice' if passes else 'error'}::{message}")
    return 0 if passes else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
