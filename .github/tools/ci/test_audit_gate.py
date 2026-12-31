"""Tests for audit_gate.py. Run from the repo root:
python3 -m unittest discover -s .github/tools/ci"""

import io
import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

import audit_gate as gate

HERE = Path(__file__).resolve().parent
WAITING = "Fixed only by the next native build."


def report(**severities: str) -> dict:
    """An `npm audit --json` report (auditReportVersion 2) with these package severities."""
    return {
        "auditReportVersion": 2,
        "vulnerabilities": {
            name.replace("_", "-"): {"name": name.replace("_", "-"), "severity": severity}
            for name, severity in severities.items()
        },
    }


def run(audit: object, allow: object, *more: str) -> tuple[int, str, str]:
    with tempfile.TemporaryDirectory() as tmp:
        audit_path, allow_path = Path(tmp) / "audit.json", Path(tmp) / "allow.json"
        audit_path.write_text(audit if isinstance(audit, str) else json.dumps(audit))
        allow_path.write_text(json.dumps(allow))
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = gate.main(["--audit", str(audit_path), "--allow", str(allow_path), *more])
    return code, out.getvalue(), err.getvalue()


class Check(unittest.TestCase):
    def test_a_high_or_critical_advisory_outside_the_allowlist_is_refused(self):
        refused, allowed, stale = gate.check(report(ws="high", tar="critical"), {})
        self.assertEqual((refused, allowed, stale), (["tar", "ws"], [], []))

    def test_moderate_and_low_advisories_pass(self):
        refused, _, _ = gate.check(report(a="moderate", b="low", c="info"), {})
        self.assertEqual(refused, [])

    def test_an_allowed_package_passes_and_is_reported(self):
        refused, allowed, stale = gate.check(report(expo_router="high"), {"expo-router": WAITING})
        self.assertEqual((refused, allowed, stale), ([], ["expo-router"], []))

    def test_allowing_one_package_does_not_allow_another(self):
        refused, _, _ = gate.check(report(expo_router="high", ws="high"), {"expo-router": WAITING})
        self.assertEqual(refused, ["ws"])

    def test_an_entry_with_nothing_left_to_allow_is_stale(self):
        _, _, stale = gate.check(report(ws="moderate"), {"ws": WAITING, "gone": WAITING})
        self.assertEqual(stale, ["gone", "ws"])

    def test_an_entry_needs_a_reason(self):
        for reason in ("", "  ", None, 1):
            with self.assertRaisesRegex(gate.GateError, "needs a reason"):
                gate.check(report(), {"ws": reason})

    def test_a_failed_audit_is_an_error_not_a_pass(self):
        for failed in ({}, {"error": {"code": "ENOLOCK"}}, {"message": "request failed"}):
            with self.assertRaisesRegex(gate.GateError, "did not return a report"):
                gate.check(failed, {})

    def test_a_package_without_a_severity_is_an_error(self):
        with self.assertRaisesRegex(gate.GateError, "without a severity"):
            gate.check({"vulnerabilities": {"ws": {}}}, {})


class Command(unittest.TestCase):
    def test_clean_exits_0(self):
        code, out, _ = run(report(a="moderate"), {})
        self.assertEqual(code, 0)
        self.assertIn("No high or critical advisory outside the allowlist (0 allowed).", out)

    def test_refused_exits_1_and_names_each_package(self):
        code, out, _ = run(report(ws="high", expo_router="high"), {"expo-router": WAITING})
        self.assertEqual(code, 1)
        self.assertIn("::error::ws has a high advisory.", out)
        self.assertIn(f"Allowed for now: expo-router (high). {WAITING}", out)
        self.assertNotIn("::error::expo-router", out)

    def test_fail_on_critical_warns_about_a_high_and_exits_0(self):
        allow = {"expo-router": WAITING}
        code, out, _ = run(report(ws="high", expo_router="high"), allow, "--fail-on", "critical")
        self.assertEqual(code, 0)
        self.assertIn("::warning::ws has a high advisory.", out)
        self.assertNotIn("::error::", out)
        self.assertIn("1 high outside the allowlist", out)
        self.assertNotIn("No high or critical advisory", out)

    def test_fail_on_critical_still_refuses_a_critical(self):
        code, out, _ = run(report(ws="high", tar="critical"), {}, "--fail-on", "critical")
        self.assertEqual(code, 1)
        self.assertIn("::error::tar has a critical advisory.", out)
        self.assertIn("::warning::ws has a high advisory.", out)

    def test_fail_on_critical_lets_an_allowed_critical_through(self):
        code, out, _ = run(report(tar="critical"), {"tar": WAITING}, "--fail-on", "critical")
        self.assertEqual(code, 0)
        self.assertIn("No high or critical advisory outside the allowlist (1 allowed).", out)

    def test_fail_on_takes_no_other_level(self):
        with self.assertRaises(SystemExit), redirect_stderr(io.StringIO()):
            gate.main(["--audit", "a.json", "--allow", "b.json", "--fail-on", "moderate"])

    def test_a_stale_entry_warns_and_still_exits_0(self):
        code, out, _ = run(report(), {"ws": WAITING})
        self.assertEqual(code, 0)
        self.assertIn("::warning::ws has no high or critical advisory any more", out)

    def test_an_empty_or_broken_report_exits_1(self):
        for broken in ("", "not json", "[]"):
            code, _, err = run(broken, {})
            self.assertEqual(code, 1)
            self.assertIn("::error::The audit report", err)

    def test_an_error_report_exits_1(self):
        code, _, err = run({"error": {"code": "ENOAUDIT", "summary": "registry down"}}, {})
        self.assertEqual(code, 1)
        self.assertIn("did not return a report", err)


class MobileAllowlist(unittest.TestCase):
    def test_every_entry_is_a_package_name_with_a_reason(self):
        allow = json.loads((HERE / "mobile-audit-allow.json").read_text(encoding="utf-8"))
        self.assertIsInstance(allow, dict)
        gate.check(report(), allow)  # raises on an entry without a reason
        for name in allow:
            self.assertRegex(name, r"^(@[a-z0-9._-]+/)?[a-z0-9._-]+$")


if __name__ == "__main__":
    unittest.main()
