"""Gate on `npm audit --json`, run by the audit job of .github/workflows/mobile.yml.

Fails on every package with a high or critical advisory, except the packages an allowlist names
with the reason each one waits. `npm audit --audit-level=high` alone cannot do this: it fails on
the advisories that only the next native build can fix, so the job would be red on every run and
a new advisory would change nothing.

The allowlist is a JSON object, package name -> reason. An entry lets every advisory in that
package through, so remove it as soon as its fix ships. An entry that no longer matches a high or
critical advisory is reported as a warning.

`--fail-on critical` fails on critical advisories only and reports the high ones as warnings. The
run on a push to main uses it: the Android release starts only from a run that succeeded, and a
high advisory published since the last push is found by the pull request and Monday runs, not by
holding back a release.

Standard library only: the audit job installs nothing.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

BLOCKING = ("high", "critical")


class GateError(Exception):
    """An input the gate cannot read; the job fails with this message."""


def blocking(report: dict) -> dict[str, str]:
    """Package name -> severity, for the packages npm audit rates high or critical."""
    found = report.get("vulnerabilities")
    if not isinstance(found, dict):
        reason = report.get("error") or report.get("message") or "no vulnerabilities object"
        raise GateError(f"npm audit did not return a report: {json.dumps(reason)[:300]}")
    rated = {}
    for name, entry in found.items():
        severity = entry.get("severity") if isinstance(entry, dict) else None
        if not isinstance(severity, str):
            raise GateError(f"npm audit lists {name} without a severity")
        if severity in BLOCKING:
            rated[name] = severity
    return rated


def check(report: dict, allow: dict[str, str]) -> tuple[list[str], list[str], list[str]]:
    """(refused, allowed, stale) package names, each sorted. `refused` fails the job; `stale` are
    allowlist entries with no high or critical advisory left."""
    for name, reason in allow.items():
        if not isinstance(reason, str) or not reason.strip():
            raise GateError(f"The allowlist entry for {name} needs a reason")
    rated = blocking(report)
    refused = sorted(name for name in rated if name not in allow)
    allowed = sorted(name for name in rated if name in allow)
    stale = sorted(name for name in allow if name not in rated)
    return refused, allowed, stale


def _load(path: Path, what: str) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as err:
        raise GateError(f"{what} ({path.name}) is not readable JSON: {err}") from err
    if not isinstance(data, dict):
        raise GateError(f"{what} ({path.name}) is not a JSON object")
    return data


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--audit", type=Path, required=True, help="npm audit --json output")
    parser.add_argument("--allow", type=Path, required=True, help="JSON: package name -> reason")
    parser.add_argument(
        "--fail-on",
        choices=BLOCKING,
        default="high",
        help="lowest severity that fails: high (and critical), or critical alone",
    )
    args = parser.parse_args(argv)
    try:
        report = _load(args.audit, "The audit report")
        allow = _load(args.allow, "The allowlist")
        refused, allowed, stale = check(report, allow)
        rated = blocking(report)
    except GateError as err:
        print(f"::error::{err}", file=sys.stderr)
        return 1
    for name in allowed:
        print(f"Allowed for now: {name} ({rated[name]}). {allow[name]}")
    for name in stale:
        print(
            f"::warning::{name} has no high or critical advisory any more: "
            f"remove it from {args.allow.name}."
        )
    failing = [name for name in refused if args.fail_on == "high" or rated[name] == "critical"]
    for name in refused:
        level = "error" if name in failing else "warning"
        print(f"::{level}::{name} has a {rated[name]} advisory. See npm audit --omit=dev.")
    if failing:
        return 1
    if refused:
        print(
            f"{len(refused)} high outside the allowlist, reported above and not failing this "
            f"run (--fail-on critical); {len(allowed)} allowed."
        )
    else:
        print(f"No high or critical advisory outside the allowlist ({len(allowed)} allowed).")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
