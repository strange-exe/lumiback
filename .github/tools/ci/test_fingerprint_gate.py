"""Tests for fingerprint_gate.py. Run from the repo root:
python3 -m unittest discover -s .github/tools/ci"""

import io
import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

import fingerprint_gate as gate

REPO = Path(__file__).resolve().parents[3]
MOBILE = REPO / "apps/mobile"
BUILD_7 = "8653db9ec0cd961a2520738a3a0d05ae11ebc085"
NEXT = "0123456789abcdef0123456789abcdef01234567"

SCRIPTS = {
    "type": "contents",
    "id": "packageJson:scripts",
    "contents": "{}",
    "reasons": ["packageJson:scripts"],
    "hash": "aaa",
}
ICON = {"type": "file", "filePath": "assets/icon.png", "reasons": ["expoConfig"], "hash": "bbb"}
PLUGIN = {"type": "file", "filePath": "plugins/with-x.js", "reasons": ["plugin"], "hash": "ccc"}


def fingerprint(digest: str, *sources: dict) -> dict:
    return {"sources": list(sources), "hash": digest}


def run(argv: list[str]) -> tuple[int, str, str]:
    out, err = io.StringIO(), io.StringIO()
    with redirect_stdout(out), redirect_stderr(err):
        code = gate.main(argv)
    return code, out.getvalue(), err.getvalue()


class Builds(unittest.TestCase):
    def test_reads_this_checkouts_native_builds(self):
        builds = gate.native_builds(MOBILE)
        self.assertEqual(builds[BUILD_7], 7)
        self.assertEqual(sorted(builds.values()), list(range(1, len(builds) + 1)))

    def test_the_command_prints_them_as_json(self):
        code, out, _ = run(["builds", "--mobile", str(MOBILE)])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out), gate.native_builds(MOBILE))

    def test_a_checkout_without_the_release_script_is_an_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            code, _, err = run(["builds", "--mobile", tmp])
        self.assertEqual(code, 1)
        self.assertIn("::error::", err)
        self.assertIn("android_release.py not found", err)

    def test_a_changelog_without_native_builds_is_an_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            mobile = Path(tmp)
            (mobile / "scripts/release").mkdir(parents=True)
            (mobile / "scripts/release/android_release.py").write_bytes(
                (MOBILE / "scripts/release/android_release.py").read_bytes()
            )
            (mobile / "src/updates").mkdir(parents=True)
            (mobile / "src/updates/changelog.ts").write_text("export {};\n", encoding="utf-8")
            with self.assertRaisesRegex(gate.GateError, "NATIVE_BUILDS not found"):
                gate.native_builds(mobile)


class ChangedSources(unittest.TestCase):
    def test_lists_changed_added_and_removed_inputs_by_name(self):
        base = fingerprint("1", SCRIPTS, ICON)
        head = fingerprint("2", {**SCRIPTS, "hash": "zzz"}, PLUGIN)
        self.assertEqual(
            gate.changed_sources(base, head),
            [
                "removed: assets/icon.png (expoConfig)",
                "changed: packageJson:scripts (packageJson:scripts)",
                "added: plugins/with-x.js (plugin)",
            ],
        )

    def test_equal_inputs_are_not_listed(self):
        self.assertEqual(gate.changed_sources(fingerprint("1", ICON), fingerprint("1", ICON)), [])

    def test_never_prints_an_inputs_contents(self):
        head = fingerprint("2", {**SCRIPTS, "hash": "zzz", "contents": "do-not-print"})
        self.assertNotIn("do-not-print", "".join(gate.changed_sources(fingerprint("1"), head)))


class Compare(unittest.TestCase):
    def test_an_unmoved_fingerprint_passes(self):
        same = fingerprint("1", SCRIPTS)
        passes, message, changed = gate.compare(same, same, {BUILD_7: 7}, {BUILD_7: 7})
        self.assertTrue(passes)
        self.assertIn("did not move", message)
        self.assertEqual(changed, [])

    def test_an_unmoved_fingerprint_passes_even_when_a_build_is_listed(self):
        same = fingerprint("1", SCRIPTS)
        passes, _, _ = gate.compare(same, same, {BUILD_7: 7}, {BUILD_7: 7, NEXT: 8})
        self.assertTrue(passes)

    def test_a_move_without_a_new_build_fails(self):
        base = fingerprint("1", SCRIPTS)
        head = fingerprint("2", {**SCRIPTS, "hash": "zzz"})
        passes, message, changed = gate.compare(base, head, {BUILD_7: 7}, {BUILD_7: 7})
        self.assertFalse(passes)
        self.assertIn("lists no new build", message)
        self.assertEqual(changed, ["changed: packageJson:scripts (packageJson:scripts)"])

    def test_a_move_with_a_new_build_passes_and_names_it(self):
        base = fingerprint("1", SCRIPTS)
        head = fingerprint("2", {**SCRIPTS, "hash": "zzz"})
        passes, message, _ = gate.compare(base, head, {BUILD_7: 7}, {BUILD_7: 7, NEXT: 8})
        self.assertTrue(passes)
        self.assertIn("build 8", message)

    def test_renumbering_a_listed_runtime_is_not_a_new_build(self):
        base = fingerprint("1", SCRIPTS)
        head = fingerprint("2", {**SCRIPTS, "hash": "zzz"})
        passes, _, _ = gate.compare(base, head, {BUILD_7: 7}, {BUILD_7: 8})
        self.assertFalse(passes)

    def test_removing_a_listed_runtime_is_not_a_new_build(self):
        base = fingerprint("1", SCRIPTS)
        head = fingerprint("2", {**SCRIPTS, "hash": "zzz"})
        passes, _, _ = gate.compare(base, head, {BUILD_7: 7, NEXT: 8}, {BUILD_7: 7})
        self.assertFalse(passes)

    def test_a_fingerprint_without_a_hash_is_an_error_not_a_pass(self):
        for broken in ({}, {"hash": ""}, {"hash": None}):
            with self.assertRaises(gate.GateError):
                gate.compare(broken, broken, {}, {})


class Command(unittest.TestCase):
    def files(self, tmp: str, base: dict, head: dict, base_builds: dict, head_builds: dict):
        paths = {}
        for name, data in (
            ("base", base),
            ("head", head),
            ("base-builds", base_builds),
            ("head-builds", head_builds),
        ):
            paths[name] = Path(tmp) / f"{name}.json"
            paths[name].write_text(json.dumps(data), encoding="utf-8")
        argv = ["compare"]
        for name, path in paths.items():
            argv += [f"--{name}", str(path)]
        return argv + ["--summary", str(Path(tmp) / "summary.md")], Path(tmp) / "summary.md"

    def test_unmoved_exits_0_and_writes_no_summary(self):
        with tempfile.TemporaryDirectory() as tmp:
            same = fingerprint("1", SCRIPTS)
            argv, summary = self.files(tmp, same, same, {BUILD_7: 7}, {BUILD_7: 7})
            code, out, _ = run(argv)
            self.assertEqual(code, 0)
            self.assertIn("did not move", out)
            self.assertNotIn("::", out)
            self.assertFalse(summary.exists())

    def test_moved_exits_1_with_an_error_and_a_summary_of_the_inputs(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = fingerprint("1", SCRIPTS)
            head = fingerprint("2", {**SCRIPTS, "hash": "zzz"})
            argv, summary = self.files(tmp, base, head, {BUILD_7: 7}, {BUILD_7: 7})
            code, out, _ = run(argv)
            self.assertEqual(code, 1)
            self.assertIn("::error::The native fingerprint moved", out)
            text = summary.read_text(encoding="utf-8")
            self.assertIn("- `changed: packageJson:scripts (packageJson:scripts)`", text)
            self.assertIn("google-services.json", text)

    def test_moved_with_a_new_build_exits_0_with_a_notice(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = fingerprint("1", SCRIPTS)
            head = fingerprint("2", {**SCRIPTS, "hash": "zzz"})
            argv, summary = self.files(tmp, base, head, {BUILD_7: 7}, {BUILD_7: 7, NEXT: 8})
            code, out, _ = run(argv)
            self.assertEqual(code, 0)
            self.assertIn("::notice::", out)
            self.assertTrue(summary.exists())

    def test_an_unreadable_fingerprint_exits_1(self):
        with tempfile.TemporaryDirectory() as tmp:
            same = fingerprint("1", SCRIPTS)
            argv, _ = self.files(tmp, same, same, {}, {})
            (Path(tmp) / "head.json").write_text("", encoding="utf-8")
            code, _, err = run(argv)
            self.assertEqual(code, 1)
            self.assertIn("::error::head.json is not readable JSON", err)


if __name__ == "__main__":
    unittest.main()
