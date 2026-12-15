"""Multi-day home leave (spec .claude/tasks/multi-day-leave-spec.md): booked by a student,
decided by their hostel's office, behind campus_settings.leave_enabled (off by default).

Two hostels, a student in each, a warden of Hostel A only, and a head warden.
"""

import asyncio
import uuid
from collections import Counter
from datetime import UTC, date, datetime, timedelta

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.push import MemoryPushSender
from app.services import home_leave
from app.services.rules import IST, ist_date
from tests.helpers import make_admin, signup
from tests.test_wardens import register_token, set_role, student

CONTACTS = {
    "phone": "9876543210",
    "emergency_name": "Sunita Sharma",
    "emergency_relation": "Mother",
    "emergency_phone": "9123456789",
}
STORED_PHONE = "+919123456789"  # how the profile keeps it
WARDEN_PHONE = "ExponentPushToken[wardenAphone01]"
ANNA_PHONE = "ExponentPushToken[annaPhone00001]"


def today() -> date:
    return ist_date(datetime.now(UTC))


def leave(start: int = 1, nights: int = 2, **extra) -> dict:
    """A booking starting `start` days from today (IST) for `nights` nights."""
    first = today() + timedelta(days=start)
    return {
        "start_day": first.isoformat(),
        "end_day": (first + timedelta(days=nights)).isoformat(),
        "destination": "Dehradun",
        "parent_knows": True,
        **extra,
    }


def book(client, headers, **kwargs):
    return client.post("/leave", json=leave(**kwargs), headers=headers)


def booked(client, headers, **kwargs) -> dict:
    r = book(client, headers, **kwargs)
    assert r.status_code == 201, r.text
    return r.json()


def decide(client, headers, leave_id: str, approve: bool = True, **extra):
    return client.post(
        f"/admin/leave/{leave_id}/decision", json={"approve": approve, **extra}, headers=headers
    )


def waiting(client, headers, view: str = "waiting") -> list[dict]:
    r = client.get("/admin/leave", params={"view": view}, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


def leaver(client, email: str, name: str, hostel_id: str) -> dict:
    """A student of `hostel_id` with an emergency contact on their profile."""
    headers = student(client, email, name, hostel_id)
    r = client.patch("/profile", json={"contacts": CONTACTS}, headers=headers)
    assert r.status_code == 200, r.text
    return headers


def leaves(db) -> list[tuple]:
    return [
        tuple(r)
        for r in db.execute(text("SELECT status, closed_at IS NOT NULL FROM home_leaves")).all()
    ]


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
    return leaver(client, "anna@geu.ac.in", "Anna", hostels["A"])


@pytest.fixture
def bina(client, hostels):
    return leaver(client, "bina@geu.ac.in", "Bina", hostels["B"])


@pytest.fixture
def warden(client, admin, hostels):
    """Warden of Hostel A only."""
    headers = signup(client, "warden.a@geu.ac.in", "Warden A")[1]
    r = set_role(client, admin, "warden.a@geu.ac.in", "warden", [hostels["A"]])
    assert r.status_code == 200, r.text
    return headers


@pytest.fixture
def head(client, admin):
    headers = signup(client, "head@geu.ac.in", "Head Warden")[1]
    r = set_role(client, admin, "head@geu.ac.in", "head_warden")
    assert r.status_code == 200, r.text
    return headers


@pytest.fixture
def on(db):
    leave_on(db)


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


def test_every_leave_route_is_404_while_flag_off(client, db, admin, warden, anna):
    """Booking, cancelling and deciding (the start and end-day routes come with their own
    steps). With the flag off they don't exist, for students and the office alike."""
    some = uuid.uuid4()
    calls = [
        (anna, "GET", "/leave", None),
        (anna, "POST", "/leave", leave()),
        (anna, "DELETE", f"/leave/{some}", None),
        (warden, "GET", "/admin/leave", None),
        (warden, "POST", f"/admin/leave/{some}/decision", {"approve": True}),
    ]
    for headers, method, path, body in calls:
        r = client.request(method, path, json=body, headers=headers)
        assert r.status_code == 404, (method, path, r.text)
    assert leaves(db) == []
    leave_on(db)
    assert client.get("/leave", headers=anna).json() == {"open": None, "past": []}
    assert waiting(client, warden) == []


# ---------- booking limits ----------


def test_book_leave_is_pending_and_tells_hostel_wardens(client, push, on, admin, warden, anna):
    register_token(client, warden, WARDEN_PHONE)
    got = booked(client, anna, start=1, nights=2, reason="Sister's wedding")
    first, last = today() + timedelta(days=1), today() + timedelta(days=3)
    assert {k: got[k] for k in ("start_day", "end_day", "nights", "status", "phase")} == {
        "start_day": first.isoformat(),
        "end_day": last.isoformat(),
        "nights": 2,
        "status": "pending",
        "phase": None,
    }
    assert (got["destination"], got["reason"]) == ("Dehradun", "Sister's wedding")
    sent = [(t, m.title, m.body, m.url, m.tag) for t, m in push.outbox]
    assert sent == [
        (
            [WARDEN_PHONE],
            "Home leave request",
            f"Anna asked to go home {home_leave.day_text(first)} to "
            f"{home_leave.day_text(last)} (2 nights).",
            "/office/leave",
            f"leave:{got['id']}",
        )
    ]
    assert client.get("/leave", headers=anna).json()["open"]["id"] == got["id"]


def test_parent_knows_is_required(client, db, on, anna):
    for declared in ({"parent_knows": False}, {"parent_knows": None}):
        assert book(client, anna, **declared).status_code == 422
    without = leave()
    del without["parent_knows"]
    assert client.post("/leave", json=without, headers=anna).status_code == 422
    assert leaves(db) == []


def test_needs_emergency_contact_on_profile(client, db, on, hostels):
    no_contact = student(client, "noor@geu.ac.in", "Noor", hostels["A"])
    r = book(client, no_contact)
    assert (r.status_code, r.json()["detail"]) == (422, home_leave.NO_CONTACT)
    no_hostel = signup(client, "hari@geu.ac.in", "Hari")[1]
    client.patch("/profile", json={"contacts": CONTACTS}, headers=no_hostel)
    r = book(client, no_hostel)
    assert (r.status_code, r.json()["detail"]) == (422, home_leave.NO_HOSTEL)
    assert leaves(db) == []


def test_fifteen_nights_ok_sixteen_refused(client, on, anna):
    r = book(client, anna, nights=16)
    assert (r.status_code, r.json()["detail"]) == (422, "Home leave is at most 15 nights.")
    assert booked(client, anna, nights=15)["nights"] == 15


def test_zero_nights_and_end_before_start_refused(client, db, on, anna):
    for nights in (0, -2):
        r = book(client, anna, nights=nights)
        assert r.status_code == 422 and "at least 1 night" in r.json()["detail"], r.text
    assert leaves(db) == []


def test_start_30_days_ahead_ok_31_refused(client, on, anna):
    r = book(client, anna, start=31)
    assert (r.status_code, r.json()["detail"]) == (422, "Book home leave at most 30 days ahead.")
    assert booked(client, anna, start=30)["status"] == "pending"


def test_start_in_past_refused(client, on, anna):
    r = book(client, anna, start=-1)
    assert (r.status_code, r.json()["detail"]) == (422, "The start day has already passed.")
    assert booked(client, anna, start=0)["start_day"] == today().isoformat()


def test_today_is_the_ist_date():
    """00:30 IST is still the day before in UTC: today is the campus date."""
    day = date(2026, 12, 19)
    now = datetime(2026, 12, 19, 0, 30, tzinfo=IST).astimezone(UTC)
    assert now.date() == date(2026, 12, 18)
    one_night = timedelta(days=1)
    assert home_leave.booking_refusal(day, day + one_night, now) is None
    yesterday = day - one_night
    assert home_leave.booking_refusal(yesterday, day, now) == "The start day has already passed."
    ahead = day + timedelta(days=30)
    assert home_leave.booking_refusal(ahead, ahead + one_night, now) is None
    assert home_leave.booking_refusal(ahead + one_night, ahead + 2 * one_night, now) is not None
    # 23:59 IST is that day's last minute, not the next day's.
    late = datetime(2026, 12, 19, 23, 59, tzinfo=IST)
    assert home_leave.booking_refusal(day, day + one_night, late) is None


def test_db_rejects_sixteen_nights_on_raw_insert(client, db, anna):
    insert = text(
        "INSERT INTO home_leaves (student_id, start_day, end_day, destination, parent_knows_at) "
        "SELECT id, :start, :end, 'Dehradun', now() FROM users WHERE email = 'anna@geu.ac.in'"
    )
    start = today()
    with pytest.raises(IntegrityError, match="ck_home_leaves_nights_range"):
        db.execute(insert, {"start": start, "end": start + timedelta(days=16)})
    db.rollback()
    db.execute(insert, {"start": start, "end": start + timedelta(days=15)})
    db.commit()


def test_booking_is_rate_limited(client, on, anna):
    for _ in range(10):
        book(client, anna, start=40)  # refused, but each try counts
    assert book(client, anna).status_code == 429


def test_a_retry_with_the_same_key_books_once(client, db, push, on, warden, anna):
    register_token(client, warden, WARDEN_PHONE)
    headers = {**anna, "Idempotency-Key": str(uuid.uuid4())}
    first = client.post("/leave", json=leave(), headers=headers)
    again = client.post("/leave", json=leave(), headers=headers)
    assert (first.status_code, again.status_code) == (201, 201)
    assert first.json() == again.json()
    assert len(leaves(db)) == 1 and len(push.outbox) == 1
    other = client.post("/leave", json=leave(nights=3), headers=headers)
    assert other.status_code == 422 and "Idempotency-Key" in other.json()["detail"]


# ---------- one open leave at a time ----------


def test_second_open_leave_is_409(client, db, on, anna):
    booked(client, anna, start=1)
    r = book(client, anna, start=10)  # not even overlapping
    assert r.status_code == 409, r.text
    assert len(leaves(db)) == 1


def test_two_simultaneous_bookings_make_one(client, db, on, anna):
    async def send() -> list[httpx.Response]:
        transport = httpx.ASGITransport(app=client.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
            return await asyncio.gather(
                *(ac.post("/leave", json=leave(start=s), headers=anna) for s in (1, 5))
            )

    assert Counter(r.status_code for r in client.portal.call(send)) == {201: 1, 409: 1}
    assert leaves(db) == [("pending", False)]


def test_can_book_again_after_decline_or_cancel(client, db, on, warden, anna):
    """(After a return: with the start and return step.)"""
    first = booked(client, anna)
    assert decide(client, warden, first["id"], approve=False).status_code == 200
    second = booked(client, anna)
    assert client.delete(f"/leave/{second['id']}", headers=anna).status_code == 204
    third = booked(client, anna)
    mine = client.get("/leave", headers=anna).json()
    assert mine["open"]["id"] == third["id"]
    assert [(p["id"], p["status"]) for p in mine["past"]] == [
        (second["id"], "cancelled"),
        (first["id"], "declined"),
    ]


# ---------- who decides ----------


def test_student_cannot_call_decision_route(client, db, on, anna):
    got = booked(client, anna)
    assert decide(client, anna, got["id"]).status_code == 403
    assert client.get("/admin/leave", headers=anna).status_code == 403
    assert leaves(db) == [("pending", False)]


def test_staff_cannot_book_leave(client, db, on, admin, warden):
    client.patch("/profile", json={"contacts": CONTACTS}, headers=warden)
    for headers in (warden, admin):
        r = book(client, headers)
        assert (r.status_code, r.json()["detail"]) == (403, "Students only")
        # The list answers (staff simply have none), as a developer viewing as a student needs.
        assert client.get("/leave", headers=headers).json() == {"open": None, "past": []}
    assert leaves(db) == []


def test_other_hostels_warden_gets_404_on_decide_and_list(client, db, on, warden, anna, bina):
    a, b = booked(client, anna), booked(client, bina)
    assert [x["id"] for x in waiting(client, warden)] == [a["id"]]
    assert decide(client, warden, b["id"]).status_code == 404  # as if it didn't exist
    assert decide(client, warden, str(uuid.uuid4())).status_code == 404
    assert client.get("/leave", headers=bina).json()["open"]["status"] == "pending"
    overview = client.get("/admin/overview", headers=warden).json()
    assert overview["pending_leave"] == 1


def test_head_warden_decides_any_hostel(client, on, admin, head, warden, anna, bina):
    a, b = booked(client, anna), booked(client, bina)
    listed = {x["name"]: x["waiting_on"] for x in waiting(client, head)}
    assert listed == {"Anna": "warden", "Bina": "head_office"}  # Hostel B has no warden
    assert client.get("/admin/overview", headers=head).json()["pending_leave"] == 2
    r = decide(client, head, b["id"])
    assert r.status_code == 200, r.text
    assert (r.json()["status"], r.json()["phase"], r.json()["decided_by"]) == (
        "approved",
        "booked",
        "Head Warden",
    )
    assert decide(client, head, a["id"], approve=False).json()["status"] == "declined"
    assert [x["id"] for x in waiting(client, head, "booked")] == [b["id"]]
    assert [x["id"] for x in waiting(client, head, "past")] == [a["id"]]


def test_decide_twice_is_409(client, on, warden, anna):
    got = booked(client, anna)
    assert decide(client, warden, got["id"]).status_code == 200
    for approve in (True, False):
        assert decide(client, warden, got["id"], approve=approve).status_code == 409


def test_called_parent_recorded_and_audited(client, db, push, on, warden, anna):
    register_token(client, anna, ANNA_PHONE)
    got = booked(client, anna, start=1, nights=2)
    r = decide(client, warden, got["id"], called_parent=True, note="Spoke to her mother")
    assert r.status_code == 200, r.text
    row = r.json()
    assert (row["called_parent"], row["note"], row["decided_by"]) == (
        True,
        "Spoke to her mother",
        "Warden A",
    )
    assert (row["emergency_name"], row["emergency_phone"]) == ("Sunita Sharma", STORED_PHONE)
    assert audit(db)[-1] == ("leave:approve", "anna@geu.ac.in (Anna), called parent")
    end = today() + timedelta(days=3)
    due = f"11:59 PM, {home_leave.day_text(end)}"  # the open test rules' return-by
    assert [(t, m.title, m.body, m.url) for t, m in push.outbox] == [
        (
            [ANNA_PHONE],
            "Home leave approved",
            f"Scan out at the gate when you leave. Back by {due}.",
            "/today",
        )
    ]
    other = booked(client, leaver(client, "chitra@geu.ac.in", "Chitra", row_hostel(db, got)))
    decide(client, warden, other["id"], approve=False)
    assert audit(db)[-1] == ("leave:decline", "chitra@geu.ac.in (Chitra)")


def row_hostel(db, got: dict) -> str:
    return str(
        db.execute(
            text("SELECT hostel_id FROM home_leaves WHERE id = :id"), {"id": got["id"]}
        ).scalar_one()
    )


def test_a_student_without_the_app_is_emailed_the_decision(client, on, warden, anna):
    got = booked(client, anna)
    decide(client, warden, got["id"], approve=False, note="Exams that week")
    mail = [m for m in client.app.state.mailer.outbox if "home leave" in m.subject]
    assert [m.to for m in mail] == ["anna@geu.ac.in"]
    assert [m.subject for m in mail] == ["Lumiback: your home leave request was declined"]
    assert "Exams that week" in mail[0].body


def test_decision_scope_follows_booking_hostel(client, db, on, admin, warden, anna, hostels):
    got = booked(client, anna)
    # The student moved to Hostel B afterwards: the leave stays with Hostel A's office.
    db.execute(
        text("UPDATE users SET hostel_id = :h WHERE email = 'anna@geu.ac.in'"), {"h": hostels["B"]}
    )
    db.commit()
    assert [x["hostel"] for x in waiting(client, warden)] == ["Hostel A"]
    assert decide(client, warden, got["id"]).status_code == 200


def test_approval_after_the_start_day_is_409(client, db, on, warden, anna):
    got = booked(client, anna, start=0, nights=3)
    db.execute(text("UPDATE home_leaves SET start_day = start_day - 1"))
    db.commit()
    r = decide(client, warden, got["id"])
    assert (r.status_code, r.json()["detail"]) == (409, "Leave dates have passed")
    assert decide(client, warden, got["id"], approve=False).status_code == 200


def test_waiting_list_shows_whom_to_call_oldest_first(client, on, warden, anna, hostels):
    first = booked(client, anna)
    chitra = leaver(client, "chitra@geu.ac.in", "Chitra", hostels["A"])
    second = booked(client, chitra, start=3, nights=1)
    rows = waiting(client, warden)
    assert [x["id"] for x in rows] == [first["id"], second["id"]]
    row = rows[0]
    assert {
        k: row[k]
        for k in ("name", "email", "hostel", "nights", "destination", "status", "waiting_on")
    } == {
        "name": "Anna",
        "email": "anna@geu.ac.in",
        "hostel": "Hostel A",
        "nights": 2,
        "destination": "Dehradun",
        "status": "pending",
        "waiting_on": "warden",
    }
    assert (row["emergency_name"], row["emergency_relation"], row["emergency_phone"]) == (
        "Sunita Sharma",
        "Mother",
        STORED_PHONE,
    )
    assert row["parent_knows_at"].endswith("+05:30")
    assert client.get("/admin/leave", params={"view": "soon"}, headers=warden).status_code == 422


# ---------- cancelling ----------


def test_cancel_pending_and_booked(client, db, on, warden, anna):
    first = booked(client, anna)
    assert client.delete(f"/leave/{first['id']}", headers=anna).status_code == 204
    assert client.delete(f"/leave/{first['id']}", headers=anna).status_code == 409
    second = booked(client, anna)
    decide(client, warden, second["id"])
    assert client.delete(f"/leave/{second['id']}", headers=anna).status_code == 204
    assert sorted(leaves(db)) == [("cancelled", True), ("cancelled", True)]
    assert decide(client, warden, first["id"]).status_code == 409


def test_cannot_cancel_once_away(client, db, on, warden, anna):
    got = booked(client, anna, start=0)
    decide(client, warden, got["id"])
    # The leave started (its outing; the start itself comes with the start and return step).
    db.execute(
        text(
            "INSERT INTO outings (student_id, home_leave_id, left_at, expected_return_at, "
            "hostel_id) SELECT student_id, id, now(), now() + interval '2 days', hostel_id "
            "FROM home_leaves"
        )
    )
    db.commit()
    assert client.delete(f"/leave/{got['id']}", headers=anna).status_code == 409
    assert leaves(db) == [("approved", False)]
    assert [x["phase"] for x in waiting(client, warden, "away")] == ["away"]


def test_cannot_cancel_someone_elses(client, db, on, anna, bina):
    got = booked(client, anna)
    assert client.delete(f"/leave/{got['id']}", headers=bina).status_code == 404
    assert client.delete(f"/leave/{uuid.uuid4()}", headers=bina).status_code == 404
    assert leaves(db) == [("pending", False)]
