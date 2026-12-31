"""Tests for api_version_gate.py. Run from the repo root:
python3 -m unittest discover -s .github/tools/ci"""

import io
import tempfile
import tomllib
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

import api_version_gate as gate

ROOT = Path(__file__).resolve().parents[3]
API = ["backend/app/api/outings.py"]


def pyproject(version: object) -> str:
    return f'[project]\nname = "outing-backend"\nversion = {version}\n'


def run(base: str, head: str, changed: list[str], summary: bool = False) -> tuple[int, str, str]:
    with tempfile.TemporaryDirectory() as tmp:
        paths = {name: Path(tmp) / name for name in ("base", "head", "changed", "summary")}
        paths["base"].write_text(base)
        paths["head"].write_text(head)
        paths["changed"].write_text("".join(f"{p}\n" for p in changed))
        argv = ["--base", str(paths["base"]), "--head", str(paths["head"])]
        argv += ["--changed", str(paths["changed"])]
        if summary:
            argv += ["--summary", str(paths["summary"])]
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = gate.main(argv)
        written = paths["summary"].read_text() if summary else ""
    return code, out.getvalue() + written, err.getvalue()


class Check(unittest.TestCase):
    def test_an_api_change_without_a_higher_version_is_refused(self):
        for changed in (API, ["backend/migrations/versions/20270101_0047_x.py"]):
            passes, message = gate.check("1.61.19", "1.61.19", changed)
            self.assertFalse(passes)
            self.assertIn(changed[0], message)
            self.assertIn("uv lock", message)

    def test_an_api_change_with_a_higher_version_passes(self):
        for head in ("1.61.20", "1.62.0", "1.62.1", "1.70.0"):
            self.assertTrue(gate.check("1.61.19", head, API)[0], head)

    def test_changes_outside_the_running_api_need_no_new_version(self):
        other = [
            "backend/tests/test_outings.py",
            "backend/uv.lock",
            "backend/pyproject.toml",
            "backend/scripts/make_admin.py",
            "backend/application.py",
            "apps/web/src/app/page.tsx",
            ".github/workflows/backend.yml",
        ]
        self.assertTrue(gate.check("1.61.19", "1.61.19", other)[0])
        self.assertTrue(gate.check("1.61.19", "1.61.19", [])[0])

    def test_a_higher_version_alone_passes(self):
        self.assertTrue(gate.check("1.61.19", "1.61.20", ["README.md"])[0])

    def test_a_lower_version_is_refused_whatever_changed(self):
        for head in ("1.61.18", "1.60.99", "0.9.0"):
            for changed in (API, []):
                passes, message = gate.check("1.61.19", head, changed)
                self.assertFalse(passes, head)
                self.assertIn("went down", message)

    def test_the_first_number_stays_one(self):
        passes, message = gate.check("1.61.19", "2.0.0", API)
        self.assertFalse(passes)
        self.assertIn("1.MINOR.PATCH", message)

    def test_the_project_s_first_number_can_be_left_behind(self):
        # The base before this gate existed carried 0.1.0.
        self.assertTrue(gate.check("0.1.0", "1.61.19", API)[0])

    def test_a_long_list_of_changes_is_cut(self):
        changed = [f"backend/app/m{i}.py" for i in range(9)]
        message = gate.check("1.0.0", "1.0.0", changed)[1]
        self.assertIn("and 4 more", message)
        self.assertNotIn("m8.py", message)

    def test_a_version_of_another_shape_is_an_error(self):
        for base, head in (("1.61", "1.61.1"), ("1.61.19", "1.62.0rc1"), ("1.61.19", "v1.62.0")):
            with self.assertRaises(gate.GateError):
                gate.check(base, head, API)


class Main(unittest.TestCase):
    def test_it_fails_the_job_and_names_the_fix(self):
        code, out, err = run(pyproject('"1.61.19"'), pyproject('"1.61.19"'), API)
        self.assertEqual(code, 1)
        self.assertIn("::error::", err)
        self.assertIn("backend/pyproject.toml", err)
        self.assertEqual(out, "")

    def test_it_passes_and_writes_the_summary(self):
        code, out, err = run(pyproject('"1.61.19"'), pyproject('"1.62.0"'), API, summary=True)
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(out.count("from 1.61.19 to 1.62.0"), 2)  # the log and the summary

    def test_unreadable_inputs_fail_with_a_reason(self):
        good = pyproject('"1.61.19"')
        for base, head in ((good, "not toml ["), (good, "[project]\n"), (pyproject(3), good)):
            code, _, err = run(base, head, API)
            self.assertEqual(code, 1)
            self.assertIn("::error::", err)

    def test_blank_lines_in_the_changed_list_are_ignored(self):
        code, _, _ = run(pyproject('"1.0.0"'), pyproject('"1.0.0"'), ["", "  ", "README.md"])
        self.assertEqual(code, 0)


class Repository(unittest.TestCase):
    def test_the_gate_reads_this_repository_s_version(self):
        version = gate.version_of(ROOT / "backend" / "pyproject.toml", "This repository's")
        self.assertEqual(gate.parts(version, "This repository's")[0], 1)

    def test_the_paths_it_watches_exist(self):
        for path in gate.API_PATHS:
            self.assertTrue((ROOT / path).is_dir(), path)

    def test_the_workflow_runs_it_on_pull_requests_with_both_versions(self):
        text = (ROOT / ".github" / "workflows" / "backend.yml").read_text(encoding="utf-8")
        self.assertIn("api_version_gate.py", text)
        self.assertIn("git show HEAD^1:backend/pyproject.toml", text)
        self.assertIn("git diff --name-only HEAD^1 HEAD", text)
        self.assertEqual(tomllib.loads(pyproject('"1.2.3"'))["project"]["version"], "1.2.3")


if __name__ == "__main__":
    unittest.main()
