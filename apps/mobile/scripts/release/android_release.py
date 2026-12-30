"""Release steps for an Android build, run by .github/workflows/android-release.yml.

known    runtime -> its build number in NATIVE_BUILDS, or an empty line
existing earlier EAS builds of a runtime -> "reuse ID", "wait ID" or "build"
superseded  GitHub compare of this commit with main -> "yes" when a newer run decides, else "no"
plan     runtime -> build number (NATIVE_BUILDS), version and release text (changelog.json)
extract  EAS build-artifacts archive -> the two per-processor APKs, under their release names
feed     point apps/web/public/app/android.json at the release's three APKs

Standard library only: it runs on the release runner without installing anything.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import tarfile
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path, PurePosixPath

MAX_ENTRIES = 200  # the archive holds a handful of files; more means it isn't ours
MAX_MEMBER = 300 * 1024 * 1024  # one APK; the universal one is about 135 MB
MAX_TOTAL = 800 * 1024 * 1024  # everything the archive says it holds, uncompressed
MAX_RATIO = 50  # zip only: APKs are already compressed, so a high ratio is a bomb

# The per-processor APKs EAS keeps from buildArtifactPaths (eas.json, profile production-apk),
# and the names the GitHub release and android.json give them.
ABI_APKS = {
    "app-arm64-v8a-release.apk": "lumiback-arm64-v8a.apk",
    "app-armeabi-v7a-release.apk": "lumiback-armeabi-v7a.apk",
}
FEED_APKS = {
    "arm64-v8a": "lumiback-arm64-v8a.apk",
    "armeabi-v7a": "lumiback-armeabi-v7a.apk",
    "universal": "lumiback.apk",
}


class ReleaseError(Exception):
    """A reason not to release; the workflow stops with this message."""


def native_builds(mobile: Path) -> dict[str, int]:
    """NATIVE_BUILDS from src/updates/changelog.ts: runtime version -> build number."""
    source = (mobile / "src/updates/changelog.ts").read_text(encoding="utf-8")
    block = re.search(r"NATIVE_BUILDS[^=]*=\s*\{(.*?)\n\};", source, re.S)
    if not block:
        raise ReleaseError("NATIVE_BUILDS not found in src/updates/changelog.ts")
    pairs = re.findall(r'^\s*"?([0-9a-f]{40})"?\s*:\s*(\d+)\s*,', block.group(1), re.M)
    return {runtime: int(build) for runtime, build in pairs}


def known(runtime: str, mobile: Path) -> int | None:
    """The build number NATIVE_BUILDS gives a runtime, or None: a runtime nobody listed yet."""
    return native_builds(mobile).get(runtime)


IN_FLIGHT = {"NEW", "IN_QUEUE", "IN_PROGRESS", "PENDING_CANCEL"}
KEEP_AT_LEAST = timedelta(hours=2)  # time left on EAS for verify and publish to fetch the files


def _when(stamp: str) -> datetime:
    return datetime.fromisoformat(stamp.replace("Z", "+00:00"))


def existing(builds: list[dict], now: str, robot: str = "") -> tuple[str, str | None]:
    """Before an EAS build of a runtime: given that runtime's earlier production-apk builds
    (eas build:list --json), "reuse" a finished one this workflow made whose files are still on
    EAS, "wait" for one still building, or "build". So a run that failed after its build doesn't
    make the next push pay for another one. With `robot` (the repo variable EAS_ROBOT_ID), only
    builds that robot started count: verify refuses anyone else's."""
    ours = [
        b for b in builds
        if b.get("message") == f"android release {str(b.get('gitCommitHash', ''))[:7]}"
        and (not robot or (b.get("initiatingActor") or {}).get("id") == robot)
    ]
    for b in ours:
        if b.get("status") in IN_FLIGHT:
            return "wait", b["id"]
    usable = [
        b for b in ours
        if b.get("status") == "FINISHED"
        and b.get("expirationDate")
        and _when(b["expirationDate"]) - _when(now) > KEEP_AT_LEAST
    ]
    if usable:
        newest = max(usable, key=lambda b: _when(b["expirationDate"]))
        return "reuse", newest["id"]
    return "build", None


# The paths that start a mobile run on a push to main (mobile.yml), less the feed. The feed
# never changes what a build contains, so this workflow's own feed commit never supersedes the
# run it came from. Pushed with RELEASE_TOKEN it does start a mobile run (and then this
# workflow again, which stops at "already released"); pushed with github.token it starts none.
MOBILE_PATHS = re.compile(r"^(apps/mobile/|apps/web/src/lib/changelog\.json$|\.github/workflows/mobile\.yml$)")
COMPARE_FILES_MAX = 300  # GitHub's compare API lists at most this many changed files


def superseded(compare: dict) -> bool:
    """Given GitHub's compare of this run's commit with main (status "ahead"): whether main's
    newer commits started a mobile run of their own, which then decides the release. A list
    GitHub cut short counts as yes, since an app change may lie past the cut."""
    files = compare.get("files") or []
    if len(files) >= COMPARE_FILES_MAX:
        return True
    return any(MOBILE_PATHS.match(f.get("filename", "")) for f in files)


def plan(runtime: str, mobile: Path) -> dict:
    """The build number for a runtime and the release text from the changelog entry that
    introduced it: the one whose summary starts "Install build N"."""
    builds = native_builds(mobile)
    if runtime not in builds:
        raise ReleaseError(
            f"runtime {runtime} is not in NATIVE_BUILDS (src/updates/changelog.ts): add the new"
            " build there before building it"
        )
    build = builds[runtime]
    entries = json.loads((mobile / "src/updates/changelog.json").read_text(encoding="utf-8"))
    prefix = re.compile(rf"^Install build {build}\b[:,]?\s*")
    found = [e for e in entries if prefix.match(e.get("summary", ""))]
    if len(found) != 1:
        raise ReleaseError(
            f"need exactly one changelog.json entry whose summary starts 'Install build {build}:'"
            f" (found {len(found)}): it gives the release its title and notes"
        )
    entry = found[0]
    rest = prefix.sub("", entry["summary"], count=1)
    notes = rest[:1].upper() + rest[1:]
    body = "\n\n".join(
        [entry["title"], entry["summary"], "\n".join(f"- {p}" for p in entry["points"])]
    )
    return {
        "build": build,
        "tag": f"build-{build}",
        "version": entry["version"],
        "title": f"Lumiback {entry['version']} ( build {build} )",
        "notes": notes,
        "body": body,
    }


def _wanted(name: str) -> str | None:
    """The release name for an archive member, or None. Refuses paths that climb out."""
    path = PurePosixPath(name.replace("\\", "/"))
    if path.is_absolute() or ".." in path.parts:
        raise ReleaseError(f"unsafe path in the artifacts archive: {name!r}")
    return ABI_APKS.get(path.name)


def _copy(src, dest: Path, limit: int) -> None:
    """Stream at most `limit` bytes; more than declared means the archive lied."""
    copied = 0
    with dest.open("xb") as out:
        while chunk := src.read(1024 * 1024):
            copied += len(chunk)
            if copied > limit:
                raise ReleaseError(f"{dest.name} is larger than the archive said")
            out.write(chunk)


def extract(archive: Path, out: Path, max_member: int = MAX_MEMBER) -> list[str]:
    """Copy the two per-processor APKs out of an EAS build-artifacts archive (tar.gz or zip,
    told apart by their first bytes) into `out`, under their release names. Only regular files
    are read, by name; nothing else in the archive is written anywhere."""
    head = archive.read_bytes()[:4] if archive.stat().st_size else b""
    found: dict[str, Path] = {}

    def claim(name: str, size: int, regular: bool) -> str | None:
        target = _wanted(name)
        if target is None:
            return None
        if not regular:
            raise ReleaseError(f"{name} is not a regular file")
        if size > max_member:
            raise ReleaseError(f"{name} is too large ({size} bytes)")
        if target in found:
            raise ReleaseError(f"more than one {PurePosixPath(name).name} in the archive")
        found[target] = out / target
        return target

    if head[:2] == b"\x1f\x8b":
        try:
            tar = tarfile.open(archive, mode="r:gz")
            members = tar.getmembers()
        except (tarfile.TarError, OSError, EOFError) as e:
            raise ReleaseError(f"unknown artifacts archive format ({e})") from None
        with tar:
            if len(members) > MAX_ENTRIES:
                raise ReleaseError(f"the artifacts archive has {len(members)} entries")
            if sum(m.size for m in members if m.isfile()) > MAX_TOTAL:
                raise ReleaseError("the artifacts archive is too large")
            for m in members:
                if target := claim(m.name, m.size, m.isfile()):
                    _copy(tar.extractfile(m), out / target, m.size)
    elif head == b"PK\x03\x04":
        with zipfile.ZipFile(archive) as z:
            infos = z.infolist()
            if any(i.filename == "AndroidManifest.xml" for i in infos):
                raise ReleaseError("this is a single APK, not the build-artifacts archive")
            if len(infos) > MAX_ENTRIES:
                raise ReleaseError(f"the artifacts archive has {len(infos)} entries")
            if sum(i.file_size for i in infos) > MAX_TOTAL:
                raise ReleaseError("the artifacts archive is too large")
            for i in infos:
                if i.file_size > 1024 * 1024 and i.file_size > MAX_RATIO * max(i.compress_size, 1):
                    raise ReleaseError(f"{i.filename} has a suspicious compression ratio")
            for i in infos:
                # Zip links are files whose Unix mode says link: refuse them like tar links.
                regular = not i.is_dir() and (i.external_attr >> 16) & 0o170000 in (0, 0o100000)
                if target := claim(i.filename, i.file_size, regular):
                    with z.open(i) as src:
                        _copy(src, out / target, i.file_size)
    else:
        raise ReleaseError("unknown artifacts archive format (not tar.gz or zip)")

    missing = [abi for abi, name in ABI_APKS.items() if name not in found]
    if missing:
        raise ReleaseError(f"the artifacts archive has no {', '.join(missing)}")
    return sorted(found)


def _file(path: Path) -> tuple[int, str]:
    digest = hashlib.md5()
    with path.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            digest.update(chunk)
    return path.stat().st_size, digest.hexdigest()


def update_feed(feed: Path, build: int, notes: str, apks: Path, repo: str) -> None:
    """Point both channels of android.json at the release's APKs. min_build and the download
    page stay as they are; the top-level size and MD5 are the universal APK's, which builds
    that download it themselves check. Refuses an older build, and the same build with other
    APKs; a rerun with the same files rewrites the file unchanged."""
    data = json.loads(feed.read_text(encoding="utf-8"))
    base = f"https://github.com/{repo}/releases/download/build-{build}"
    files = {abi: _file(apks / name) for abi, name in FEED_APKS.items()}
    apks_entry = {
        abi: {"url": f"{base}/{FEED_APKS[abi]}", "size": s, "md5": m} for abi, (s, m) in files.items()
    }
    for channel in ("preview", "production"):
        old = data.get(channel) or {}
        if old.get("build", 0) > build:
            raise ReleaseError(f"build {build} is older than {channel}'s build {old['build']}")
        # A build number names one set of APKs: phones already on it are never offered it again,
        # so a rerun may rewrite the same files but never swap in others.
        if old.get("build") == build and old.get("apks") != apks_entry:
            raise ReleaseError(
                f"{channel} already offers build {build} with other files: release a new build number"
            )
        size, md5 = files["universal"]
        data[channel] = {
            "build": build,
            "min_build": old.get("min_build", 1),
            "url": old.get("url", "https://lumiback.abhinesh.codes/download"),
            "notes": notes,
            "size": size,
            "md5": md5,
            "apks": apks_entry,
        }
    # LF on every OS, like the rest of the repo (prettier's endOfLine).
    feed.write_bytes((json.dumps(data, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="cmd", required=True)
    for name in ("plan", "known"):
        p = sub.add_parser(name)
        p.add_argument("--runtime", required=True)
        p.add_argument("--mobile", type=Path, default=Path("."))
    x = sub.add_parser("existing")
    x.add_argument("--builds", type=Path, required=True, help="eas build:list --json output")
    x.add_argument("--robot", default="", help="EAS_ROBOT_ID: count only builds it started")
    s = sub.add_parser("superseded")
    s.add_argument("--compare", type=Path, required=True, help="GitHub compare API output")
    e = sub.add_parser("extract")
    e.add_argument("--archive", type=Path, required=True)
    e.add_argument("--out", type=Path, required=True)
    f = sub.add_parser("feed")
    f.add_argument("--feed", type=Path, required=True)
    f.add_argument("--build", type=int, required=True)
    f.add_argument("--notes", required=True)
    f.add_argument("--apks", type=Path, required=True)
    f.add_argument("--repo", required=True)
    args = parser.parse_args(argv)
    try:
        if args.cmd == "plan":
            print(json.dumps(plan(args.runtime, args.mobile)))
        elif args.cmd == "known":
            build = known(args.runtime, args.mobile)
            print("" if build is None else build)
        elif args.cmd == "existing":
            builds = json.loads(args.builds.read_text(encoding="utf-8") or "[]")
            now = datetime.now(timezone.utc).isoformat()
            listed = builds if isinstance(builds, list) else [builds]
            action, build_id = existing(listed, now, args.robot)
            print(action, build_id or "")
        elif args.cmd == "superseded":
            compare = json.loads(args.compare.read_text(encoding="utf-8"))
            print("yes" if superseded(compare) else "no")
        elif args.cmd == "extract":
            print("\n".join(extract(args.archive, args.out)))
        else:
            update_feed(args.feed, args.build, args.notes, args.apks, args.repo)
    except ReleaseError as err:
        print(f"::error::{err}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
