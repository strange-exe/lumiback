"""Tests for android_release.py. Run: python3 -m unittest discover -s scripts/release (in apps/mobile)."""

import gzip
import hashlib
import io
import json
import tarfile
import tempfile
import unittest
import zipfile
from contextlib import redirect_stdout
from pathlib import Path

import android_release as rel

MOBILE = Path(__file__).resolve().parents[2]
REPO = MOBILE.parents[1]
BUILD_5 = "436637811e98372663d9dfefc975ca677157676f"
BUILD_6 = "cc8f700acdc2dfe5a39902ebb8f7193ad17fab2d"

# The build-5 GitHub release, written by hand on 2026-11-17: the plan must reproduce it.
BUILD_5_BODY = (
    "Sheets you can swipe away\n\n"
    "Install build 5: pull a sheet down by its handle to close it, and the screen behind fades"
    " instead of sliding.\n\n"
    "- Pull any sheet down by its handle or title to close it. A quick flick is enough; let go"
    " early and it settles back.\n"
    "- When a sheet opens or closes, the dimmed screen behind it fades instead of sliding up"
    " with it.\n"
    "- With animations turned off in Android's settings, sheets simply fade in and out.\n"
    "- Starting two shares at the same moment keeps both, and after you sign out this phone no"
    " longer gets your notifications."
)

FAKE_APK = b"PK\x03\x04" + b"apk bytes "  # contents don't matter outside the zip check


def tar_gz(members: dict[str, bytes], links: dict[str, str] | None = None) -> bytes:
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w:gz") as tar:
        for name, data in members.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
        for name, target in (links or {}).items():
            info = tarfile.TarInfo(name)
            info.type = tarfile.SYMTYPE
            info.linkname = target
            tar.addfile(info)
    return raw.getvalue()


def zipped(members: dict[str, bytes]) -> bytes:
    raw = io.BytesIO()
    with zipfile.ZipFile(raw, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in members.items():
            z.writestr(name, data)
    return raw.getvalue()


OUT = "android/app/build/outputs/apk/release/"
BOTH = {OUT + "app-arm64-v8a-release.apk": FAKE_APK + b"64", OUT + "app-armeabi-v7a-release.apk": FAKE_APK + b"32"}


class Plan(unittest.TestCase):
    def test_build_5_reproduces_its_hand_written_release(self):
        plan = rel.plan(BUILD_5, MOBILE)
        self.assertEqual(plan["build"], 5)
        self.assertEqual(plan["tag"], "build-5")
        self.assertEqual(plan["version"], "1.22.0")
        self.assertEqual(plan["title"], "Lumiback 1.22.0 ( build 5 )")
        self.assertEqual(plan["body"], BUILD_5_BODY)
        # android.json's notes for build 5, as published.
        self.assertEqual(
            plan["notes"],
            "Pull a sheet down by its handle to close it, and the screen behind fades instead of"
            " sliding.",
        )

    def test_build_6_is_found_by_its_runtime(self):
        plan = rel.plan(BUILD_6, MOBILE)
        self.assertEqual((plan["build"], plan["version"]), (6, "1.25.0"))
        self.assertTrue(plan["notes"].startswith("The re-cut lantern"))

    def test_known_names_the_build_or_nothing(self):
        self.assertEqual(rel.known(BUILD_6, MOBILE), 6)
        self.assertIsNone(rel.known("0" * 40, MOBILE))

    def test_known_prints_the_build_number_or_an_empty_line(self):
        out = io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(rel.main(["known", "--runtime", BUILD_6, "--mobile", str(MOBILE)]), 0)
            self.assertEqual(rel.main(["known", "--runtime", "0" * 40, "--mobile", str(MOBILE)]), 0)
        self.assertEqual(out.getvalue(), "6\n\n")

    def test_an_unknown_runtime_is_refused(self):
        with self.assertRaisesRegex(rel.ReleaseError, "NATIVE_BUILDS"):
            rel.plan("0" * 40, MOBILE)

    def test_a_build_without_its_install_entry_is_refused(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / "src/updates").mkdir(parents=True)
            (root / "src/updates/changelog.ts").write_text(
                'export const NATIVE_BUILDS = {\n  "' + "a" * 40 + '": 7,\n};\n'
            )
            (root / "src/updates/changelog.json").write_text(
                json.dumps([{"version": "2.0.0", "title": "T", "summary": "Nothing", "points": ["p"]}])
            )
            with self.assertRaisesRegex(rel.ReleaseError, "Install build 7"):
                rel.plan("a" * 40, root)


def eas(id, status, sha="a" * 40, message=None, expires="2027-01-01T00:00:00.000Z", actor=None):
    build = {"id": id, "status": status, "gitCommitHash": sha, "expirationDate": expires}
    if message is not None:
        build["message"] = message
    if actor is not None:
        build["initiatingActor"] = {"id": actor}
    return build


NOW = "2026-12-19T12:00:00Z"
OURS = "android release aaaaaaa"


class Existing(unittest.TestCase):
    """What to do before starting an EAS build: a failed release run must not cost a second one."""

    def test_nothing_earlier_means_build(self):
        self.assertEqual(rel.existing([], NOW), ("build", None))

    def test_a_finished_build_of_ours_is_reused(self):
        builds = [eas("old", "FINISHED", message=OURS, expires="2026-12-30T00:00:00Z"),
                  eas("new", "FINISHED", message=OURS)]
        self.assertEqual(rel.existing(builds, NOW), ("reuse", "new"))

    def test_one_still_building_means_wait(self):
        for status in ("NEW", "IN_QUEUE", "IN_PROGRESS"):
            self.assertEqual(rel.existing([eas("b", status, message=OURS)], NOW), ("wait", "b"))

    def test_builds_not_made_by_the_workflow_are_ignored(self):
        builds = [eas("local", "FINISHED"), eas("other", "FINISHED", message="testing")]
        self.assertEqual(rel.existing(builds, NOW), ("build", None))

    def test_a_message_for_another_commit_is_ignored(self):
        self.assertEqual(rel.existing([eas("x", "FINISHED", message="android release bbbbbbb")], NOW), ("build", None))

    def test_expired_or_nearly_expired_and_failed_builds_are_ignored(self):
        builds = [eas("gone", "FINISHED", message=OURS, expires="2026-12-19T12:30:00Z"),
                  eas("bad", "ERRORED", message=OURS), eas("stop", "CANCELED", message=OURS)]
        self.assertEqual(rel.existing(builds, NOW), ("build", None))

    def test_with_the_robot_known_only_its_builds_count(self):
        # verify refuses anyone else's build, so reusing or waiting on one would stall releases.
        theirs = [eas("theirs", "FINISHED", message=OURS, actor="someone"),
                  eas("busy", "IN_PROGRESS", message=OURS, actor="someone"), eas("anon", "FINISHED", message=OURS)]
        self.assertEqual(rel.existing(theirs, NOW, robot="robot"), ("build", None))
        ours = theirs + [eas("ours", "FINISHED", message=OURS, actor="robot")]
        self.assertEqual(rel.existing(ours, NOW, robot="robot"), ("reuse", "ours"))
        self.assertEqual(rel.existing(theirs, NOW), ("wait", "busy"))  # robot not set: anyone's

    def test_existing_reads_the_robot_from_the_command_line(self):
        with tempfile.TemporaryDirectory() as d:
            listed = Path(d) / "builds.json"
            listed.write_text(json.dumps([eas("ours", "FINISHED", message=OURS, actor="robot")]))
            out = io.StringIO()
            with redirect_stdout(out):
                rel.main(["existing", "--builds", str(listed), "--robot", "someone"])
                rel.main(["existing", "--builds", str(listed), "--robot", ""])
        self.assertEqual(out.getvalue(), "build \nreuse ours\n")


def compare(*files):
    return {"status": "ahead", "files": [{"filename": f} for f in files]}


class Superseded(unittest.TestCase):
    """Whether main's newer commits started a mobile run of their own, which then decides."""

    def test_a_newer_app_change_supersedes(self):
        for changed in ("apps/mobile/src/x.ts", "apps/web/src/lib/changelog.json", ".github/workflows/mobile.yml"):
            self.assertTrue(rel.superseded(compare("apps/web/src/a.tsx", changed)), changed)

    def test_web_backend_and_the_feed_commit_do_not(self):
        # The feed commit this workflow pushes with github.token starts no run, and a feed
        # change never alters a build: counting it would leave the next build unreleased.
        files = ("apps/web/src/app/page.tsx", "apps/web/public/app/android.json", "backend/app/main.py",
                 "apps/mobile-notes.md")
        self.assertFalse(rel.superseded(compare(*files)))

    def test_a_list_github_cut_short_counts_as_superseded(self):
        # The compare API lists at most 300 files: an app change may be past the cut.
        self.assertTrue(rel.superseded(compare(*[f"backend/f{i}.py" for i in range(300)])))

    def test_superseded_prints_yes_or_no(self):
        with tempfile.TemporaryDirectory() as d:
            newer, web = Path(d) / "newer.json", Path(d) / "web.json"
            newer.write_text(json.dumps(compare("apps/mobile/app.json")))
            web.write_text(json.dumps(compare("apps/web/x.ts")))
            out = io.StringIO()
            with redirect_stdout(out):
                rel.main(["superseded", "--compare", str(newer)])
                rel.main(["superseded", "--compare", str(web)])
        self.assertEqual(out.getvalue(), "yes\nno\n")


class Extract(unittest.TestCase):
    def run_extract(self, archive: bytes) -> dict[str, bytes]:
        with tempfile.TemporaryDirectory() as d:
            src, out = Path(d) / "artifacts", Path(d) / "out"
            src.write_bytes(archive)
            out.mkdir()
            names = rel.extract(src, out)
            return {n: (out / n).read_bytes() for n in names}

    def test_tar_gz_gives_both_apks_under_release_names(self):
        got = self.run_extract(tar_gz(BOTH))
        self.assertEqual(
            got,
            {"lumiback-arm64-v8a.apk": FAKE_APK + b"64", "lumiback-armeabi-v7a.apk": FAKE_APK + b"32"},
        )

    def test_zip_gives_both_apks(self):
        self.assertEqual(len(self.run_extract(zipped(BOTH))), 2)

    def test_a_missing_apk_is_refused(self):
        with self.assertRaisesRegex(rel.ReleaseError, "armeabi-v7a"):
            self.run_extract(tar_gz({OUT + "app-arm64-v8a-release.apk": FAKE_APK}))

    def test_two_apks_for_one_processor_are_refused(self):
        twice = dict(BOTH, **{"other/app-arm64-v8a-release.apk": FAKE_APK})
        with self.assertRaisesRegex(rel.ReleaseError, "more than one"):
            self.run_extract(tar_gz(twice))

    def test_a_link_in_place_of_an_apk_is_refused(self):
        archive = tar_gz(
            {OUT + "app-armeabi-v7a-release.apk": FAKE_APK},
            links={OUT + "app-arm64-v8a-release.apk": "/etc/passwd"},
        )
        with self.assertRaisesRegex(rel.ReleaseError, "not a regular file"):
            self.run_extract(archive)

    def test_paths_never_leave_the_output_folder(self):
        archive = tar_gz({"../../app-arm64-v8a-release.apk": FAKE_APK, OUT + "app-armeabi-v7a-release.apk": FAKE_APK})
        with tempfile.TemporaryDirectory() as d:
            src, out = Path(d) / "a", Path(d) / "out"
            src.write_bytes(archive)
            out.mkdir()
            with self.assertRaisesRegex(rel.ReleaseError, "unsafe path"):
                rel.extract(src, out)
            self.assertEqual(sorted(p.name for p in Path(d).iterdir()), ["a", "out"])

    def test_an_oversized_member_is_refused_before_reading(self):
        with self.assertRaisesRegex(rel.ReleaseError, "too large"):
            with tempfile.TemporaryDirectory() as d:
                src, out = Path(d) / "a", Path(d) / "out"
                src.write_bytes(tar_gz(BOTH))
                out.mkdir()
                rel.extract(src, out, max_member=4)

    def test_too_many_entries_are_refused(self):
        many = {f"junk/{i}.txt": b"x" for i in range(rel.MAX_ENTRIES + 1)}
        with self.assertRaisesRegex(rel.ReleaseError, "entries"):
            self.run_extract(tar_gz(dict(BOTH, **many)))

    def test_a_highly_compressed_zip_member_is_refused(self):
        bomb = zipped(dict(BOTH, **{"pad.bin": b"\0" * 2_000_000}))
        with self.assertRaisesRegex(rel.ReleaseError, "compression ratio"):
            self.run_extract(bomb)

    def test_a_bare_apk_is_not_an_artifacts_archive(self):
        with self.assertRaisesRegex(rel.ReleaseError, "a single APK"):
            self.run_extract(zipped({"AndroidManifest.xml": b"x", "classes.dex": b"y"}))

    def test_an_unknown_format_is_refused(self):
        with self.assertRaisesRegex(rel.ReleaseError, "format"):
            self.run_extract(b"<html>expired</html>")

    def test_gzip_that_is_not_tar_is_refused(self):
        with self.assertRaisesRegex(rel.ReleaseError, "format"):
            self.run_extract(gzip.compress(b"plain text, no tar headers" * 40))


class Feed(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.root = Path(self.dir.name)
        self.feed = self.root / "android.json"
        self.feed.write_text((REPO / "apps/web/public/app/android.json").read_text())
        self.apks = self.root / "dist"
        self.apks.mkdir()
        for name, data in {
            "lumiback.apk": b"universal",
            "lumiback-arm64-v8a.apk": b"sixty-four",
            "lumiback-armeabi-v7a.apk": b"thirty-two",
        }.items():
            (self.apks / name).write_bytes(data)

    def tearDown(self):
        self.dir.cleanup()

    def current_build(self):
        # The copied feed is the live one, which moves forward with every release.
        return json.loads(self.feed.read_text())["production"]["build"]

    def test_both_channels_point_at_the_new_build(self):
        new = self.current_build() + 1
        rel.update_feed(self.feed, new, "New notes.", self.apks, "strange-exe/lumiback")
        feed = json.loads(self.feed.read_text())
        md5 = hashlib.md5(b"universal").hexdigest()
        for channel in ("preview", "production"):
            info = feed[channel]
            self.assertEqual(info["build"], new)
            self.assertEqual(info["min_build"], 1)  # kept, never raised here
            self.assertEqual(info["url"], "https://lumiback.abhinesh.codes/download")
            self.assertEqual(info["notes"], "New notes.")
            self.assertEqual((info["size"], info["md5"]), (9, md5))
            self.assertEqual(info["apks"]["universal"], {
                "url": f"https://github.com/strange-exe/lumiback/releases/download/build-{new}/lumiback.apk",
                "size": 9,
                "md5": md5,
            })
            self.assertEqual(
                info["apks"]["arm64-v8a"]["url"],
                f"https://github.com/strange-exe/lumiback/releases/download/build-{new}/lumiback-arm64-v8a.apk",
            )
            self.assertEqual(info["apks"]["armeabi-v7a"]["size"], len(b"thirty-two"))
        self.assertTrue(self.feed.read_text().endswith("}\n"))

    def test_an_older_build_than_the_feed_is_refused(self):
        with self.assertRaisesRegex(rel.ReleaseError, "older"):
            rel.update_feed(self.feed, self.current_build() - 1, "x", self.apks, "strange-exe/lumiback")

    def test_a_rerun_with_the_same_files_changes_nothing(self):
        new = self.current_build() + 1
        rel.update_feed(self.feed, new, "New notes.", self.apks, "strange-exe/lumiback")
        written = self.feed.read_bytes()
        rel.update_feed(self.feed, new, "New notes.", self.apks, "strange-exe/lumiback")
        self.assertEqual(self.feed.read_bytes(), written)

    def test_the_same_build_with_other_files_is_refused(self):
        # A build number names one set of APKs: phones on that build are never offered it again,
        # so a second, different set under the same number would reach only some phones.
        new = self.current_build() + 1
        rel.update_feed(self.feed, new, "New notes.", self.apks, "strange-exe/lumiback")
        written = self.feed.read_bytes()
        (self.apks / "lumiback-arm64-v8a.apk").write_bytes(b"rebuilt")
        with self.assertRaisesRegex(rel.ReleaseError, f"preview already offers build {new} with other files"):
            rel.update_feed(self.feed, new, "New notes.", self.apks, "strange-exe/lumiback")
        self.assertEqual(self.feed.read_bytes(), written)  # left as it was

    def test_the_written_file_keeps_the_feeds_formatting(self):
        original = self.feed.read_text()
        before = json.loads(original)
        rel.update_feed(self.feed, self.current_build() + 1, before["production"]["notes"], self.apks, "strange-exe/lumiback")
        # Same layout as the hand-written file: 2-space indent, keys in the same order.
        self.assertEqual(list(json.loads(self.feed.read_text())["production"]), list(before["production"]))
        self.assertIn('\n  "preview": {\n    "build": ', self.feed.read_text())
        self.assertNotIn(b"\r", self.feed.read_bytes())  # LF, also when run on Windows


if __name__ == "__main__":
    unittest.main()
