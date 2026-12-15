"""Multi-day home leave (spec .claude/tasks/multi-day-leave-spec.md): booked by a student,
decided by their hostel's office, behind campus_settings.leave_enabled (off by default).

Two hostels, a student in each, a warden of Hostel A only, and a head warden.
"""

import pytest
from sqlalchemy import text

from app.push import MemoryPushSender
from tests.helpers import make_admin, signup
from tests.test_wardens import set_role, student


def audit(db) -> list[tuple]:
    return [
        tuple(r) for r in db.execute(text("SELECT action, target FROM admin_audit ORDER BY id"))
    ]


def leave_on(db, on: bool = True) -> None:
    db.execute(text("UPDATE campus_settings SET leave_enabled = :on"), {"on": on})
    db.commit()


@pytest.fixture
def push(client) -> MemoryPushSender:
    sender = MemoryPushSender()
    client.app.state.push = sender
    return sender


@pytest.fixture
def admin(client, db):
    headers = signup(client, "office@geu.ac.in", "Office")[1]
    make_admin(db, "office@geu.ac.in")
    return headers


@pytest.fixture
def hostels(client, admin) -> dict[str, str]:
    """{"A": id, "B": id}, both on the default rules."""
    default = next(
        r for r in client.get("/admin/rule-sets", headers=admin).json() if r["is_default"]
    )
    ids = {}
    for name in ("A", "B"):
        r = client.post(
            "/admin/hostels",
            json={"name": f"Hostel {name}", "rule_set_id": default["id"]},
            headers=admin,
        )
        assert r.status_code == 201, r.text
        ids[name] = next(h["id"] for h in r.json() if h["name"] == f"Hostel {name}")
    return ids


@pytest.fixture
def anna(client, hostels):
    return student(client, "anna@geu.ac.in", "Anna", hostels["A"])


# ---------- the flag ----------


def test_campus_reports_leave_enabled_even_without_rules(client, db):
    riya = signup(client, "riya@geu.ac.in", "Riya")[1]  # no hostel: the campus default rules
    assert client.get("/campus", headers=riya).json()["leave_enabled"] is False
    leave_on(db)
    assert client.get("/campus", headers=riya).json()["leave_enabled"] is True
    # No rules set up: the early answer still says so (apps show the leave panel).
    db.execute(text("UPDATE campus_settings SET default_rule_set_id = NULL"))
    db.commit()
    body = client.get("/campus", headers=riya).json()
    assert (body["today"], body["leave_enabled"]) == (None, True)


def test_settings_put_without_leave_enabled_keeps_it(client, db, admin):
    assert client.get("/admin/settings", headers=admin).json()["leave_enabled"] is False
    leave_on(db)
    # An older settings page doesn't know the flag: it stays on.
    r = client.put("/admin/settings", json={"scan_retention_days": 90}, headers=admin)
    assert r.status_code == 200 and r.json()["leave_enabled"] is True
    assert client.get("/admin/settings", headers=admin).json()["leave_enabled"] is True


def test_turning_leave_on_is_audited(client, db, admin, hostels):
    body = {"scan_retention_days": 180}
    r = client.put("/admin/settings", json={**body, "leave_enabled": True}, headers=admin)
    assert r.status_code == 200 and r.json()["leave_enabled"] is True
    client.put("/admin/settings", json={**body, "leave_enabled": True}, headers=admin)
    client.put("/admin/settings", json={**body, "leave_enabled": False}, headers=admin)
    assert audit(db)[-3:] == [
        ("settings", "keep scans 180 d, home leave on"),
        ("settings", "keep scans 180 d"),  # no change, nothing said about it
        ("settings", "keep scans 180 d, home leave off"),
    ]
    found = client.get("/admin/audit", params={"area": "leave"}, headers=admin)
    assert found.status_code == 200, found.text  # an audit area of its own (later commits)


def test_only_admins_switch_leave_on(client, db, admin, hostels):
    headers = signup(client, "warden.a@geu.ac.in", "Warden A")[1]
    set_role(client, admin, "warden.a@geu.ac.in", "warden", [hostels["A"]])
    r = client.put(
        "/admin/settings", json={"scan_retention_days": 180, "leave_enabled": True}, headers=headers
    )
    assert r.status_code == 403
    assert db.execute(text("SELECT leave_enabled FROM campus_settings")).scalar_one() is False


def test_overview_reports_the_flag_and_leave_counts(client, db, admin):
    overview = client.get("/admin/overview", headers=admin).json()
    assert (overview["leave_enabled"], overview["pending_leave"], overview["on_leave"]) == (
        False,
        0,
        0,
    )
    leave_on(db)
    assert client.get("/admin/overview", headers=admin).json()["leave_enabled"] is True
