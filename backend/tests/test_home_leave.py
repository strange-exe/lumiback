"""Multi-day home leave (spec .claude/tasks/multi-day-leave-spec.md): booked by a student,
decided by their hostel's office, behind campus_settings.leave_enabled (off by default).

Two hostels, a student in each, a warden of Hostel A only, and a head warden.
"""

import asyncio
import csv
import io
import uuid
from collections import Counter
from datetime import UTC, date, datetime, time, timedelta

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.api import home_leave as home_leave_api
from app.models import CampusSettings, User, UserRole
from app.push import MemoryPushSender
from app.schemas import LeaveIn
from app.services import accounts, alerts, home_leave
from app.services import admin as admin_svc
from app.services import outings as outings_svc
from app.services.rules import IST, ist_date
from app.services.safe_return import PER_STUDENT, reserve
from tests.helpers import (
    GATE,
    JUST_DUE_TODAY_SQL,
    PASSWORD,
    create_gate,
    kiosk_qr,
    make_admin,
    set_rules,
    signup,
)
from tests.test_wardens import register_token, run_sweep, set_role, student, user_id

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

    def fields() -> tuple:
        body = client.get("/campus", headers=riya).json()
        return body["leave_enabled"], body["leave_booking"]

    assert fields() == (False, False)
    leave_on(db)
    assert fields() == (True, True)
    # No rules set up: the early answer still says so (apps show the leave panel).
    db.execute(text("UPDATE campus_settings SET default_rule_set_id = NULL"))
    db.commit()
    body = client.get("/campus", headers=riya).json()
    assert (body["today"], body["leave_enabled"], body["leave_booking"]) == (None, True, True)


def test_campus_shows_leave_while_on_or_for_an_open_leave_and_booking_only_while_on(
    client, db, anna, bina
):
    def fields(headers) -> tuple:
        body = client.get("/campus", headers=headers).json()
        return body["leave_enabled"], body["leave_booking"]

    assert fields(anna) == (False, False)
    leave_on(db)
    assert fields(anna) == (True, True)
    got = booked(client, anna)
    leave_on(db, False)
    assert fields(anna) == (True, False)
    assert fields(bina) == (False, False)
    # No rules set up: the early answer says the same.
    db.execute(text("DELETE FROM day_rules"))
    db.commit()
    body = client.get("/campus", headers=anna).json()
    assert (body["today"], body["leave_enabled"], body["leave_booking"]) == (None, True, False)
    assert client.delete(f"/leave/{got['id']}", headers=anna).status_code == 204
    assert fields(anna) == (False, False)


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


def test_overview_shows_leave_while_on_or_any_leave_is_on_record_in_scope(
    client, db, admin, warden, head, hostels, anna
):
    """Off, the office keeps its Leave page while any leave of its hostels exists, open or
    closed: the Leave page is the register of home leave."""
    warden_b = signup(client, "warden.b@geu.ac.in", "Warden B")[1]
    assert set_role(client, admin, "warden.b@geu.ac.in", "warden", [hostels["B"]]).is_success

    def shown() -> dict:
        people = {"A": warden, "B": warden_b, "head": head, "admin": admin}
        return {
            k: client.get("/admin/overview", headers=h).json()["leave_enabled"]
            for k, h in people.items()
        }

    assert shown() == {"A": False, "B": False, "head": False, "admin": False}
    leave_on(db)
    assert shown() == {"A": True, "B": True, "head": True, "admin": True}
    got = booked(client, anna)
    leave_on(db, False)
    assert shown() == {"A": True, "B": False, "head": True, "admin": True}
    assert client.delete(f"/leave/{got['id']}", headers=anna).status_code == 204
    assert shown() == {"A": True, "B": False, "head": True, "admin": True}  # on record
    db.execute(text("DELETE FROM home_leaves"))
    db.commit()
    assert shown() == {"A": False, "B": False, "head": False, "admin": False}


def test_only_booking_is_refused_while_flag_off(client, db, push, admin, warden, anna):
    """Off stops new bookings only: every other leave route answers as when on (here, with no
    leave at all, empty lists and "No such leave")."""
    register_token(client, warden, WARDEN_PHONE)
    push.outbox.clear()
    some = uuid.uuid4()
    r = client.get("/leave", headers=anna)
    assert (r.status_code, r.json()) == (200, {"open": None, "past": []})
    r = book(client, anna)
    assert (r.status_code, r.json()) == (409, {"detail": "Home leave is switched off right now."})
    assert leaves(db) == [] and push.outbox == []
    calls = [
        (anna, "DELETE", f"/leave/{some}", None),
        (anna, "POST", f"/leave/{some}/start", None),
        (warden, "POST", f"/admin/leave/{some}/decision", {"approve": True}),
        (warden, "POST", f"/admin/leave/{some}/end-day", {"end_day": today().isoformat()}),
    ]
    for headers, method, path, body in calls:
        r = client.request(method, path, json=body, headers=headers)
        assert (r.status_code, r.json()) == (404, {"detail": "No such leave"}), (method, path)
    for view in ("waiting", "booked", "away", "past"):
        assert waiting(client, warden, view) == []
    # The leave register's routes answer like GET /admin/leave.
    r = client.get("/admin/leave/past", headers=warden)
    assert (r.status_code, r.json()) == (200, {"items": [], "next_before": None})
    assert csv_rows(leave_csv(client, warden, today(), today())) == []
    assert leaves(db) == []


def test_refusing_a_booking_while_off_takes_no_rate_limit_hit(client, db, anna):
    for _ in range(12):
        assert book(client, anna).status_code == 409
    leave_on(db)
    assert book(client, anna).status_code == 201


def test_without_signing_in_every_leave_route_is_401_on_or_off(client, db, warden, anna):
    """Sign-in is checked before anything else, so an unauthenticated caller can tell neither
    the flag nor whether a leave exists. Pinned so a change of that order is a decision."""
    leave_on(db)
    real = approved(client, warden, anna, start=1)["id"]
    bad_token = {"Authorization": "Bearer not-a-token"}
    bodies = set()
    for flag in (False, True):
        leave_on(db, flag)
        for some in (real, str(uuid.uuid4())):
            calls = [
                ("GET", "/leave", None),
                ("POST", "/leave", leave()),
                ("DELETE", f"/leave/{some}", None),
                ("POST", f"/leave/{some}/start", None),
                ("GET", "/admin/leave", None),
                ("GET", "/admin/leave/past", None),
                ("GET", f"/admin/leave/register.csv?from={today()}&to={today()}", None),
                ("POST", f"/admin/leave/{some}/decision", {"approve": True}),
                ("POST", f"/admin/leave/{some}/end-day", {"end_day": today().isoformat()}),
            ]
            for method, path, body in calls:
                for headers in (None, bad_token):
                    r = client.request(method, path, json=body, headers=headers)
                    assert r.status_code == 401, (flag, method, path, headers, r.text)
                    bodies.add(r.text)
    assert len(bodies) == 1
    assert leaves(db) == [("approved", False)]


def test_a_student_on_the_office_routes_is_403_on_or_off(client, db, anna):
    some = uuid.uuid4()
    for flag in (False, True):
        leave_on(db, flag)
        assert client.get("/admin/leave", headers=anna).status_code == 403
        r = decide(client, anna, str(some))
        assert r.status_code == 403


def test_existing_leaves_live_on_after_the_switch_goes_off(
    client, db, push, on, warden, anna, hostels
):
    """Switching off writes nothing to any leave: each keeps its whole life."""
    register_token(client, anna, ANNA_PHONE)
    first = booked(client, anna, start=2)
    chitra = leaver(client, "chitra@geu.ac.in", "Chitra", hostels["A"])
    second = booked(client, chitra, start=2)
    leave_on(db, False)
    assert leaves(db) == [("pending", False), ("pending", False)]
    assert client.get("/leave", headers=anna).json()["open"]["id"] == first["id"]
    assert {x["id"] for x in waiting(client, warden)} == {first["id"], second["id"]}
    push.outbox.clear()
    assert decide(client, warden, first["id"]).status_code == 200
    assert [m.title for t, m in push.outbox if ANNA_PHONE in t] == ["Home leave approved"]
    assert decide(client, warden, second["id"], approve=False).status_code == 200
    new_end = today() + timedelta(days=5)
    assert end_day(client, warden, first["id"], new_end).status_code == 200
    assert client.delete(f"/leave/{first['id']}", headers=anna).status_code == 204
    assert book(client, leaver(client, "dia@geu.ac.in", "Dia", hostels["A"])).status_code == 409
    assert sorted(leaves(db)) == [("cancelled", True), ("declined", True)]


def test_a_retry_of_a_saved_booking_after_the_switch_goes_off_is_201(client, db, on, anna):
    headers = {**anna, "Idempotency-Key": str(uuid.uuid4())}
    first = client.post("/leave", json=leave(), headers=headers)
    assert first.status_code == 201, first.text
    leave_on(db, False)
    again = client.post("/leave", json=leave(), headers=headers)
    assert (again.status_code, again.json()["id"]) == (201, first.json()["id"])
    assert len(leaves(db)) == 1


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
    first = client.post("/leave", json=leave(reason="Exams over"), headers=headers)
    again = client.post("/leave", json=leave(reason="Exams over"), headers=headers)
    assert (first.status_code, again.status_code) == (201, 201)
    assert first.json() == again.json()
    assert len(leaves(db)) == 1 and len(push.outbox) == 1
    other = client.post("/leave", json=leave(nights=3), headers=headers)
    assert other.status_code == 422 and "Idempotency-Key" in other.json()["detail"]
    # What's kept for the retry is the leave's id, never what the student wrote (the privacy
    # page: ids, counts and a hash only; audit run-21 hardening).
    kept = db.execute(text("SELECT response::text FROM idempotent_requests")).scalar_one()
    assert "Dehradun" not in kept and "Exams" not in kept


def test_a_replayed_booking_answers_from_the_leave_as_it_is(client, db, on, warden, anna):
    headers = {**anna, "Idempotency-Key": str(uuid.uuid4())}
    first = client.post("/leave", json=leave(reason="Exams over"), headers=headers).json()
    assert first["reason"] == "Exams over"
    decide(client, warden, first["id"])
    again = client.post("/leave", json=leave(reason="Exams over"), headers=headers)
    assert again.status_code == 201, again.text
    assert (again.json()["id"], again.json()["status"]) == (first["id"], "approved")
    assert again.json()["destination"] == "Dehradun"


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


def test_promoting_a_student_with_leave_open_is_refused(client, db, on, admin, anna, hostels):
    """A student made staff with a leave open could decide it themselves: settle it first."""
    got = booked(client, anna)
    for role, ids in (("warden", [hostels["A"]]), ("head_warden", [])):
        r = set_role(client, admin, "anna@geu.ac.in", role, ids)
        assert r.status_code == 409 and "home leave" in r.json()["detail"], r.text
    assert client.delete(f"/leave/{got['id']}", headers=anna).status_code == 204
    r = set_role(client, admin, "anna@geu.ac.in", "warden", [hostels["A"]])
    assert r.status_code == 200, r.text


def make_warden_in_db(db, email: str, hostel_id: str) -> None:
    """Staff with a leave of their own, as set_role no longer allows (an account changed before
    it refused, or a role change racing a booking)."""
    db.execute(
        text("UPDATE users SET role = 'warden', hostel_id = NULL WHERE email = :e"), {"e": email}
    )
    db.execute(
        text(
            "INSERT INTO warden_hostels (user_id, hostel_id) "
            "SELECT id, :h FROM users WHERE email = :e"
        ),
        {"e": email, "h": hostel_id},
    )
    db.commit()


def test_staff_never_decide_move_or_start_their_own_leave(
    client, db, on, gate, warden, anna, hostels
):
    got = approved(client, warden, anna)
    make_warden_in_db(db, "anna@geu.ac.in", hostels["A"])
    later = today() + timedelta(days=5)
    assert end_day(client, anna, got["id"], later).status_code == 404  # as if it didn't exist
    r = scan(client, anna, gate, purpose="leave")  # an ordinary outing, not their leave
    assert r.status_code == 200 and r.json()["outing"]["home_leave"] is None, r.text
    db.execute(text("UPDATE home_leaves SET status = 'pending', decided_by = NULL"))
    db.commit()
    assert decide(client, anna, got["id"]).status_code == 404
    assert leaves(db) == [("pending", False)]


def test_a_closed_leave_shows_no_family_contact(client, on, warden, anna):
    """The contact is for calling about an open leave; a closed one's row leaves it out, so an
    office the student has since left never reads the family's current number."""
    got = booked(client, anna)
    [row] = waiting(client, warden)
    assert (row["emergency_name"], row["emergency_phone"]) == ("Sunita Sharma", STORED_PHONE)
    client.delete(f"/leave/{got['id']}", headers=anna)
    [row] = waiting(client, warden, "past")
    assert (row["name"], row["status"]) == ("Anna", "cancelled")
    assert (row["emergency_name"], row["emergency_relation"], row["emergency_phone"]) == (
        None,
        None,
        None,
    )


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


def test_office_notes_are_one_clean_line_or_none(client, db, on, warden, anna):
    """The decision note goes to the student (push and email) and the end-day note onto an
    escalation: no control or invisible formatting characters, and a blank note is no note
    (audit run-21 hardening)."""
    got = booked(client, anna)
    flipped = "Approved" + chr(0x202E) + "denied"
    for bad in (flipped, "line one\nline two"):
        r = decide(client, warden, got["id"], approve=False, note=bad)
        assert r.status_code == 422, (bad, r.text)
    r = decide(client, warden, got["id"], approve=False, note="   ")
    assert r.status_code == 200 and r.json()["note"] is None
    assert db.execute(text("SELECT note FROM home_leaves")).scalar_one() is None
    other = approved(client, warden, anna)
    r = end_day(client, warden, other["id"], today() + timedelta(days=3), note=flipped)
    assert r.status_code == 422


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


# ---------- starting: the gate asks, or the student says they've left ----------

AT_GATE = {"lat": GATE["lat"], "lng": GATE["lng"], "accuracy_m": 8}
SELF_RETURN = (
    "Home leave ends when you scan in at the gate, or when the hostel office records your return."
)
OLDER_APP = (
    "You have home leave booked today. Update Lumiback to choose home leave or a short trip, "
    "or tap I've left for home in the app."
)


@pytest.fixture
def gate(client, admin):
    return create_gate(client, admin)


def scan(client, headers, gate, **extra):
    """A scan at the gate from an app that can show the leave question (`ask_if_leave`)."""
    body = {"qr": kiosk_qr(client, gate["kiosk_token"]), **AT_GATE, "ask_if_leave": True}
    return client.post("/gates/scan", json={**body, **extra}, headers=headers)


def approved(client, warden, headers, start: int = 0, nights: int = 2) -> dict:
    got = booked(client, headers, start=start, nights=nights)
    assert decide(client, warden, got["id"]).status_code == 200
    return got


def start(client, headers, leave_id: str):
    return client.post(f"/leave/{leave_id}/start", headers=headers)


def outings(db) -> list[tuple]:
    """(leave id, back?, out via, in via) of every outing, oldest first."""
    return [
        tuple(r)
        for r in db.execute(
            text(
                "SELECT home_leave_id::text, returned_at IS NOT NULL, out_via, in_via "
                "FROM outings ORDER BY created_at"
            )
        )
    ]


def gate_scans(db) -> list[tuple]:
    return [
        tuple(r) for r in db.execute(text("SELECT direction, result FROM gate_scans ORDER BY id"))
    ]


def age_scans(db) -> None:
    """Past the 60 s replay window without waiting."""
    db.execute(text("UPDATE gate_scans SET scanned_at = scanned_at - interval '2 minutes'"))
    db.commit()


def brief(got: dict) -> dict:
    return {k: got[k] for k in ("id", "start_day", "end_day")}


def test_gate_asks_home_leave_or_short_trip_and_records_nothing(client, db, on, gate, warden, anna):
    got = approved(client, warden, anna, start=0, nights=2)
    r = scan(client, anna, gate)
    assert r.status_code == 409, r.text
    end = home_leave.day_text(today() + timedelta(days=2))
    assert r.json()["detail"] == {
        "code": "leave_or_trip",
        "leave": brief(got),
        "message": (
            f"You have home leave booked until {end}. "
            "Are you leaving for home, or going on a short trip?"
        ),
    }
    assert (outings(db), gate_scans(db)) == ([], [])  # asked before anything was written


def test_an_older_app_gets_a_plain_message(client, db, on, gate, warden, anna):
    approved(client, warden, anna)
    r = scan(client, anna, gate, ask_if_leave=False)
    assert (r.status_code, r.json()["detail"]) == (409, OLDER_APP)
    assert (outings(db), gate_scans(db)) == ([], [])


def test_gate_out_in_window_starts_leave_with_end_day_due(client, db, on, gate, warden, anna):
    got = approved(client, warden, anna, start=0, nights=2)
    assert scan(client, anna, gate).status_code == 409  # the question first
    r = scan(client, anna, gate, purpose="leave")  # the answer is no double scan
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["direction"], body["outing"]["home_leave"]) == ("out", brief(got))
    outing = body["outing"]
    assert (outing["destination"], outing["purpose"], outing["out_via"]) == (
        "Dehradun",
        "Home leave",
        "gate",
    )
    due = datetime.fromisoformat(outing["expected_return_at"])
    end = today() + timedelta(days=2)
    assert (due.date(), due.strftime("%H:%M")) == (end, "23:59")  # the end day's return-by
    assert outing["running_late_choices"] == []
    assert outings(db) == [(got["id"], False, "gate", None)]
    assert gate_scans(db) == [("out", "accepted")]
    mine = client.get("/leave", headers=anna).json()["open"]
    assert (mine["status"], mine["phase"]) == ("approved", "away")
    current = client.get("/outings/current", headers=anna).json()
    assert current["home_leave"] == brief(got)
    history = client.get("/outings", headers=anna).json()["items"]
    assert [o["home_leave"] for o in history] == [brief(got)]


def test_gate_out_ignores_day_rules_and_form_day(client, db, on, gate, warden, anna):
    got = approved(client, warden, anna)
    set_rules(db, "closed", needs_form=True)  # no outings now, and they need a form
    r = scan(client, anna, gate, purpose="trip")
    assert r.status_code == 422  # a short trip still follows today's rules
    r = scan(client, anna, gate, purpose="leave")
    assert r.status_code == 200, r.text
    assert r.json()["outing"]["home_leave"]["id"] == got["id"]


def test_short_trip_is_an_ordinary_outing_and_keeps_the_leave_booked(
    client, db, on, gate, warden, anna
):
    got = approved(client, warden, anna, start=0, nights=2)
    r = scan(client, anna, gate, purpose="trip")
    assert r.status_code == 200, r.text
    outing = r.json()["outing"]
    assert (outing["home_leave"], outing["purpose"]) == (None, None)
    assert datetime.fromisoformat(outing["expected_return_at"]).date() == today()
    assert client.get("/leave", headers=anna).json()["open"]["phase"] == "booked"
    age_scans(db)
    back = scan(client, anna, gate, purpose="leave")  # tapping in: the purpose is ignored
    assert back.json()["direction"] == "in"
    assert client.get("/leave", headers=anna).json()["open"]["phase"] == "booked"
    age_scans(db)
    r = scan(client, anna, gate, purpose="leave")  # later that day they go home
    assert r.json()["outing"]["home_leave"] == brief(got)
    assert outings(db) == [(None, True, "gate", "gate"), (got["id"], False, "gate", None)]


def test_gate_out_before_window_is_ordinary_outing(client, db, on, gate, warden, anna):
    got = approved(client, warden, anna, start=1)
    r = scan(client, anna, gate, purpose="leave")  # tomorrow's leave can't start today
    assert r.status_code == 200, r.text
    assert r.json()["outing"]["home_leave"] is None
    age_scans(db)
    scan(client, anna, gate)
    # The end day is not a leave day: the leave can no longer start (the sweep expires it).
    db.execute(text("UPDATE home_leaves SET start_day = :d - 1, end_day = :d"), {"d": today()})
    db.commit()
    age_scans(db)
    r = scan(client, anna, gate)
    assert r.status_code == 200, r.text
    assert r.json()["outing"]["home_leave"] is None
    assert start(client, anna, got["id"]).status_code == 409


def test_gate_out_starts_leave_while_flag_off(client, db, on, gate, warden, anna, bina):
    got = approved(client, warden, anna)
    leave_on(db, False)
    r = scan(client, anna, gate)
    assert (r.status_code, r.json()["detail"]["code"]) == (409, "leave_or_trip")
    r = scan(client, anna, gate, purpose="leave")
    assert r.status_code == 200, r.text
    assert r.json()["outing"]["home_leave"] == brief(got)
    # No leave at all: a purpose is ignored.
    r = scan(client, bina, gate, purpose="leave")
    assert r.status_code == 200 and r.json()["outing"]["home_leave"] is None
    assert [o[0] for o in outings(db)] == [got["id"], None]


def test_a_leave_never_starts_safe_return(client, db, on, gate, warden, anna):
    client.patch("/profile", json={"emergency_email": "sunita@example.com"}, headers=anna)
    approved(client, warden, anna)
    r = scan(client, anna, gate, purpose="leave", safe_return=True)
    assert r.status_code == 200, r.text
    assert r.json()["outing"]["safe_return_session_id"] is None
    assert db.execute(text("SELECT count(*) FROM share_sessions")).scalar_one() == 0


def test_self_start_only_in_window(client, db, on, warden, anna, bina):
    got = booked(client, anna, start=1)
    assert start(client, anna, got["id"]).status_code == 409  # waiting for a decision
    decide(client, warden, got["id"])
    r = start(client, anna, got["id"])
    assert r.status_code == 409 and home_leave.day_text(today() + timedelta(days=1)) in r.text
    assert start(client, bina, got["id"]).status_code == 404  # not hers
    assert start(client, anna, str(uuid.uuid4())).status_code == 404
    db.execute(text("UPDATE home_leaves SET start_day = :d"), {"d": today()})
    db.commit()
    r = start(client, anna, got["id"])
    assert r.status_code == 201, r.text
    assert (r.json()["home_leave"]["id"], r.json()["out_via"]) == (got["id"], "self")
    assert outings(db) == [(got["id"], False, "self", None)]


def test_self_start_twice_is_409(client, db, on, warden, anna):
    got = approved(client, warden, anna)
    assert start(client, anna, got["id"]).status_code == 201
    r = start(client, anna, got["id"])
    assert (r.status_code, r.json()["detail"]) == (409, "This leave has already started.")
    assert len(outings(db)) == 1


def test_self_start_while_out_is_409(client, db, on, gate, warden, anna):
    got = approved(client, warden, anna)
    assert scan(client, anna, gate, purpose="trip").status_code == 200
    r = start(client, anna, got["id"])
    assert r.status_code == 409 and "Scan in at the gate first" in r.json()["detail"]
    assert outings(db) == [(None, False, "gate", None)]


def test_self_start_works_while_flag_off(client, db, on, warden, anna):
    got = approved(client, warden, anna)
    leave_on(db, False)
    r = start(client, anna, got["id"])
    assert r.status_code == 201, r.text
    assert outings(db) == [(got["id"], False, "self", None)]


def test_scan_replay_within_60s_neither_double_starts_nor_ends(client, db, on, gate, warden, anna):
    got = approved(client, warden, anna)
    assert scan(client, anna, gate, purpose="leave").status_code == 200
    again = scan(client, anna, gate, purpose="leave")
    assert again.status_code == 409 and "You just scanned" in again.json()["detail"]
    assert outings(db) == [(got["id"], False, "gate", None)]
    assert leaves(db) == [("approved", False)]


LEAVE_STARTED = "Your home leave has already started. Scan in at the gate when you're back."


def test_a_gate_scan_just_after_the_app_start_does_not_end_the_leave(
    client, db, on, gate, warden, anna
):
    """ "I've left for home" in the app, then a tap at the gate on the way out (or the answer
    "leaving for home" to a question asked before the app start): not a return."""
    got = approved(client, warden, anna)
    assert start(client, anna, got["id"]).status_code == 201
    for extra in ({}, {"purpose": "leave"}):
        r = scan(client, anna, gate, **extra)
        assert (r.status_code, r.json()["detail"]) == (409, LEAVE_STARTED)
    assert (outings(db), gate_scans(db)) == ([(got["id"], False, "self", None)], [])
    assert leaves(db) == [("approved", False)]
    # Later on, a tap at the gate is the return.
    db.execute(text("UPDATE outings SET left_at = left_at - interval '1 hour'"))
    db.commit()
    r = scan(client, anna, gate)
    assert r.json()["direction"] == "in", r.text
    assert leaves(db) == [("approved", True)]


def test_answering_leave_again_after_a_gate_start_does_not_end_it(
    client, db, on, gate, warden, anna
):
    got = approved(client, warden, anna)
    assert scan(client, anna, gate, purpose="leave").status_code == 200
    age_scans(db)
    r = scan(client, anna, gate, purpose="leave")  # past the replay window: still no return
    assert (r.status_code, r.json()["detail"]) == (409, LEAVE_STARTED)
    assert outings(db) == [(got["id"], False, "gate", None)]


def test_asking_leave_or_trip_gives_the_safe_return_slot_back(
    client, db, on, gate, admin, warden, anna
):
    client.patch("/profile", json={"emergency_email": "sunita@example.com"}, headers=anna)
    approved(client, warden, anna)
    for _ in range(PER_STUDENT.max_hits + 1):
        r = scan(client, anna, gate, safe_return=True)
        assert r.json()["detail"]["code"] == "leave_or_trip"
    anna_id = uuid.UUID(user_id(client, admin, "anna@geu.ac.in"))
    assert client.portal.call(reserve, client.app.state.limiter, anna_id, "sunita@example.com")


def test_start_reads_the_leave_as_it_is_under_the_lock(client, db, on, warden, anna):
    """The gate reads the leave (startable) before start locks it: a change committed in
    between, such as the office moving the end day, is what the outing gets."""
    approved(client, warden, anna, start=0, nights=2)
    later = today() + timedelta(days=4)
    student_id = db.execute(text("SELECT student_id FROM home_leaves")).scalar_one()

    async def run() -> datetime:
        async with client.app.state.sessionmaker() as session:
            student = await session.get(User, student_id)
            now = datetime.now(UTC)
            leave = await home_leave.startable(session, student, now)
            assert leave is not None
            db.execute(text("UPDATE home_leaves SET end_day = :d"), {"d": later})
            db.commit()
            outing = await home_leave.start(session, student, leave.id, now)
            due = outing.expected_return_at
            await session.rollback()
            return due

    assert client.portal.call(run).astimezone(IST).date() == later


def test_im_back_refuses_a_leave_outing_where_it_closes(client, db, on, warden, anna):
    """The "I'm back" refusal comes from the same read of the open outing as the close (which
    is pinned to that outing's id), not from a separate earlier check, so a leave started in
    between can't be ended from the app (audit run-21 hardening). This checks the refusal at
    the close; the pinning is mark_return's conditional update."""
    got = approved(client, warden, anna, start=0)
    assert start(client, anna, got["id"]).status_code == 201
    student_id = db.execute(text("SELECT student_id FROM home_leaves")).scalar_one()

    async def run() -> None:
        async with client.app.state.sessionmaker() as session:
            with pytest.raises(outings_svc.OnLeave):
                await outings_svc.mark_return(session, student_id, pepper="p", refuse_leave=True)
            await session.rollback()

    client.portal.call(run)
    assert outings(db) == [(got["id"], False, "self", None)]


def test_the_sweep_skips_a_leave_being_started(client, db, on, warden, anna):
    """A start at the last moment of its last start day, while the sweep expires leaves just
    after midnight: the sweep must not close a leave whose outing is opening."""
    got = approved(client, warden, anna, start=0, nights=1)
    student_id = db.execute(text("SELECT student_id FROM home_leaves")).scalar_one()
    midnight = ist_at(today() + timedelta(days=1), 0, 1)  # its end day: too late to start

    async def run() -> int:
        maker = client.app.state.sessionmaker
        async with maker() as starting, maker() as sweeping:
            student = await starting.get(User, student_id)
            await home_leave.start(starting, student, uuid.UUID(got["id"]), datetime.now(UTC))
            await sweeping.execute(text("SET LOCAL lock_timeout = '2s'"))
            swept = await alerts.leave_sweep(
                sweeping, midnight, await alerts.timings(sweeping), "https://x.test", enabled=True
            )
            await sweeping.commit()
            await starting.commit()
            return swept

    assert client.portal.call(run) == 0
    assert sweep_at(client, midnight) == 0  # started: its outing ends it
    assert leaves(db) == [("approved", False)]
    assert outings(db) == [(got["id"], False, "self", None)]


def test_a_booking_during_a_hostel_move_is_for_the_new_hostel(client, db, on, hostels, anna):
    """The request read the student before a move committed: the booking waits for the move
    and books from the hostel they are in now, not the one it read (audit run-21 hardening)."""
    student_id = db.execute(
        text("SELECT id FROM users WHERE email = 'anna@geu.ac.in'")
    ).scalar_one()

    async def run() -> uuid.UUID | None:
        maker = client.app.state.sessionmaker
        async with maker() as moving, maker() as booking:
            student = await booking.get(User, student_id)  # as the request read it: Hostel A
            moved = await moving.get(User, student_id, with_for_update=True)
            assert moved is not None
            moved.hostel_id = uuid.UUID(hostels["B"])
            await moving.flush()
            task = asyncio.create_task(
                home_leave.book(booking, student, LeaveIn(**leave()), datetime.now(UTC))
            )
            await asyncio.sleep(0.5)  # the booking is waiting on the move
            await moving.commit()
            got = await task
            await booking.commit()
            return got.hostel_id

    assert client.portal.call(run) == uuid.UUID(hostels["B"])


def test_a_booking_waiting_on_a_turn_off_books_nothing(client, db, on, anna):
    """The request signed in before the account was turned off: the booking waits for the
    turn-off, sees it, and saves no leave (turning an account off closes its leave, and its
    lock_open found none to close)."""
    student_id = db.execute(
        text("SELECT id FROM users WHERE email = 'anna@geu.ac.in'")
    ).scalar_one()

    async def run() -> None:
        maker = client.app.state.sessionmaker
        async with maker() as turning_off, maker() as booking:
            student = await booking.get(User, student_id)  # as the request read it: active
            target = await turning_off.get(User, student_id, with_for_update=True)
            assert target is not None
            target.deactivated_at = datetime.now(UTC)
            await turning_off.flush()
            task = asyncio.create_task(
                home_leave.book(booking, student, LeaveIn(**leave()), datetime.now(UTC))
            )
            await asyncio.sleep(0.5)  # the booking is waiting on the turn-off
            assert not task.done()
            await turning_off.commit()
            with pytest.raises(home_leave.AccountOff):
                await task

    client.portal.call(run)
    assert leaves(db) == []


def test_a_booking_refused_for_a_turned_off_account_answers_401(client, on, anna, monkeypatch):
    """The same answer the sign-in check gives a turned-off account, so the app signs out."""

    async def turned_off(*_args, **_kwargs):
        raise home_leave.AccountOff

    monkeypatch.setattr(home_leave_api.svc, "book", turned_off)
    r = book(client, anna)
    assert r.status_code == 401, r.text


def test_a_promotion_waits_for_a_booking_in_flight(client, db, on, admin, anna):
    """A role change checks "no open leave" only after any booking in flight has committed,
    so a student isn't made staff with a leave waiting (audit run-21 hardening)."""
    student_id = db.execute(
        text("SELECT id FROM users WHERE email = 'anna@geu.ac.in'")
    ).scalar_one()
    actor_id = db.execute(
        text("SELECT id FROM users WHERE email = 'office@geu.ac.in'")
    ).scalar_one()

    async def run() -> None:
        maker = client.app.state.sessionmaker
        async with maker() as booking, maker() as promoting:
            student = await booking.get(User, student_id)
            await home_leave.book(booking, student, LeaveIn(**leave()), datetime.now(UTC))
            actor = await promoting.get(User, actor_id)
            target = await promoting.get(User, student_id)
            task = asyncio.create_task(
                admin_svc.set_role(promoting, actor, target, UserRole.HEAD_WARDEN)
            )
            await asyncio.sleep(0.5)  # the role change is waiting on the booking
            await booking.commit()
            with pytest.raises(admin_svc.LeaveOpen):
                await task

    client.portal.call(run)
    role = db.execute(text("SELECT role FROM users WHERE id = :i"), {"i": student_id}).scalar_one()
    assert (role, leaves(db)) == ("student", [("pending", False)])


def test_a_hostel_with_open_leave_cannot_be_deleted(client, db, on, admin, hostels, anna):
    """Its office decides and runs the leave: deleting the hostel would leave it with nobody
    who looks after it (audit run-21 hardening). Closed leave doesn't stop it."""
    got = booked(client, anna)
    r = client.delete(f"/admin/hostels/{hostels['A']}", headers=admin)
    assert r.status_code == 409, r.text
    assert "home leave" in r.json()["detail"]
    assert db.execute(text("SELECT count(*) FROM hostels")).scalar_one() == 2
    assert client.delete(f"/leave/{got['id']}", headers=anna).status_code == 204
    assert client.delete(f"/admin/hostels/{hostels['A']}", headers=admin).status_code == 200


def test_deleting_a_hostel_waits_for_a_booking_in_flight(client, db, on, admin, hostels, anna):
    """A booking holds its student's row; the delete takes its students' rows before looking
    for open leave, so it waits, sees the booking and refuses, instead of deadlocking on the
    hostel row (audit run-21 review)."""
    student_id = db.execute(
        text("SELECT id FROM users WHERE email = 'anna@geu.ac.in'")
    ).scalar_one()

    async def run() -> int:
        async with client.app.state.sessionmaker() as booking:
            student = await booking.get(User, student_id)
            await home_leave.book(booking, student, LeaveIn(**leave()), datetime.now(UTC))
            deleting = asyncio.create_task(
                asyncio.to_thread(client.delete, f"/admin/hostels/{hostels['A']}", headers=admin)
            )
            await asyncio.sleep(1)  # the delete is waiting on Anna's row
            assert not deleting.done()
            await booking.commit()
            return (await deleting).status_code

    assert client.portal.call(run) == 409
    assert db.execute(text("SELECT count(*) FROM hostels")).scalar_one() == 2


def test_cannot_check_out_while_away(client, db, on, warden, anna):
    got = approved(client, warden, anna)
    start(client, anna, got["id"])
    r = client.post("/outings", json={"destination": "Rajpur Road"}, headers=anna)
    assert r.status_code == 409
    assert client.delete(f"/leave/{got['id']}", headers=anna).status_code == 409


# ---------- coming back ----------


def test_return_scan_days_later_is_not_stale(client, db, on, gate, warden, anna):
    got = approved(client, warden, anna, start=0, nights=3)
    assert scan(client, anna, gate, purpose="leave").status_code == 200
    # Two days away: an ordinary outing this old would ask "coming in or going out?".
    db.execute(text("UPDATE outings SET left_at = left_at - interval '2 days'"))
    db.commit()
    age_scans(db)
    r = scan(client, anna, gate, ask_if_stale=True)
    assert r.status_code == 200, r.text
    assert (r.json()["direction"], r.json()["outing"]["in_via"]) == ("in", "gate")
    assert outings(db) == [(got["id"], True, "gate", "gate")]
    assert leaves(db) == [("approved", True)]
    mine = client.get("/leave", headers=anna).json()
    assert mine["open"] is None
    assert [(p["id"], p["phase"]) for p in mine["past"]] == [(got["id"], "back")]


def test_gate_in_closes_leave_and_another_can_be_booked(client, db, on, gate, warden, anna):
    approved(client, warden, anna)
    scan(client, anna, gate, purpose="leave")
    age_scans(db)
    assert scan(client, anna, gate).json()["direction"] == "in"
    assert leaves(db) == [("approved", True)]
    assert booked(client, anna, start=5)["status"] == "pending"


def test_self_return_refused_on_leave(client, db, on, warden, anna):
    got = approved(client, warden, anna)
    start(client, anna, got["id"])
    r = client.post("/outings/current/return", headers=anna)
    assert (r.status_code, r.json()["detail"]) == (409, SELF_RETURN)
    assert outings(db) == [(got["id"], False, "self", None)]
    assert leaves(db) == [("approved", False)]


def test_office_return_correction_closes_leave(client, db, on, warden, anna):
    got = approved(client, warden, anna)
    outing = start(client, anna, got["id"]).json()
    db.execute(text("UPDATE outings SET left_at = left_at - interval '3 hours'"))
    db.commit()
    at = (datetime.now(UTC) - timedelta(hours=1)).isoformat()
    r = client.post(
        f"/admin/outings/{outing['id']}/correction",
        json={"kind": "return", "returned_at": at, "reason": "Back at the hostel office"},
        headers=warden,
    )
    assert r.status_code == 200, r.text
    assert outings(db) == [(got["id"], True, "self", "staff")]
    assert leaves(db) == [("approved", True)]


def test_office_records_the_return_of_a_leave_begun_over_30_days_ago(client, db, on, warden, anna):
    """15 nights and an overstay can pass the 30-day limit on corrections: the office can still
    end a leave that is under way."""
    got = approved(client, warden, anna)
    outing = start(client, anna, got["id"]).json()
    db.execute(
        text(
            "UPDATE outings SET left_at = now() - interval '31 days', "
            "expected_return_at = now() - interval '16 days'"
        )
    )
    db.commit()
    at = (datetime.now(UTC) - timedelta(hours=1)).isoformat()
    r = client.post(
        f"/admin/outings/{outing['id']}/correction",
        json={"kind": "return", "returned_at": at, "reason": "Came back without scanning"},
        headers=warden,
    )
    assert r.status_code == 200, r.text
    assert leaves(db) == [("approved", True)]
    # Once ended, it is as old as any other outing: no more changes.
    r = client.post(
        f"/admin/outings/{outing['id']}/correction",
        json={"kind": "return_time", "returned_at": at, "reason": "Wrong time"},
        headers=warden,
    )
    assert (r.status_code, r.json()["detail"]) == (
        409,
        "Outings older than 30 days can't be changed.",
    )


def test_without_rules_a_leave_is_due_at_8_pm(client, db, on, warden, anna):
    """Spec Q1: the end day's return-by, or 8 PM when no rules apply (here: the student's
    hostel was removed and the campus has no default)."""
    got = approved(client, warden, anna, start=0, nights=2)
    db.execute(text("UPDATE users SET hostel_id = NULL WHERE email = 'anna@geu.ac.in'"))
    db.execute(text("UPDATE campus_settings SET default_rule_set_id = NULL"))
    db.commit()
    outing = start(client, anna, got["id"]).json()
    due = datetime.fromisoformat(outing["expected_return_at"]).astimezone(IST)
    assert (due.date(), due.strftime("%H:%M")) == (today() + timedelta(days=2), "20:00")


def test_running_late_refused_on_leave(client, db, on, warden, anna):
    got = approved(client, warden, anna)
    start(client, anna, got["id"])
    assert client.get("/outings/current", headers=anna).json()["running_late_choices"] == []
    r = client.post("/outings/current/running-late", json={"minutes": 15}, headers=anna)
    assert (r.status_code, r.json()["detail"]) == (
        409,
        "Running late isn't available on home leave. Call the hostel office.",
    )


def test_return_still_works_with_flag_off(client, db, on, gate, warden, anna):
    got = approved(client, warden, anna)
    scan(client, anna, gate, purpose="leave")
    leave_on(db, False)
    age_scans(db)
    r = scan(client, anna, gate)
    assert r.status_code == 200 and r.json()["direction"] == "in", r.text
    assert outings(db) == [(got["id"], True, "gate", "gate")]
    assert leaves(db) == [("approved", True)]


def test_return_cancels_queued_leave_alerts(client, db, on, gate, warden, anna):
    got = approved(client, warden, anna)
    scan(client, anna, gate, purpose="leave")
    db.execute(
        text(
            "INSERT INTO alert_outbox (key, kind, mode, user_id) "
            "SELECT :k, 'leave-due', 'push_or_email', student_id FROM home_leaves"
        ),
        {"k": f"leave-due:{got['id']}"},
    )
    db.commit()
    age_scans(db)
    scan(client, anna, gate)
    unsent = db.execute(
        text("SELECT count(*) FROM alert_outbox WHERE key = :k AND failed_at IS NULL"),
        {"k": f"leave-due:{got['id']}"},
    ).scalar_one()
    assert unsent == 0


def test_a_late_leave_escalates_and_the_office_sees_it_is_leave(
    client, db, push, on, admin, warden, anna
):
    got = approved(client, warden, anna)
    start(client, anna, got["id"])
    db.execute(
        text(
            "UPDATE outings SET left_at = now() - interval '2 days', "
            "expected_return_at = now() - interval '41 minutes', "
            "overdue_notified_at = now() - interval '11 minutes'"
        )
    )
    db.commit()
    assert run_sweep(client, push).escalated == 1
    [e] = client.get("/admin/escalations", headers=warden).json()
    assert (e["name"], e["home_leave"]) == ("Anna", True)


# ---------- the office's numbers and lists ----------


def test_hostel_change_blocked_while_leave_open(client, db, on, admin, warden, anna, hostels):
    got = booked(client, anna)
    anna_id = user_id(client, admin, "anna@geu.ac.in")

    def move():
        return client.post(
            f"/admin/students/{anna_id}/hostel", json={"hostel_id": hostels["B"]}, headers=admin
        )

    r = move()
    assert r.status_code == 409 and "home leave" in r.json()["detail"], r.text
    decide(client, warden, got["id"])
    assert move().status_code == 409  # booked
    client.delete(f"/leave/{got['id']}", headers=anna)
    assert move().status_code == 200


def test_overview_counts_pending_and_on_leave_not_out_now(
    client, db, on, admin, warden, anna, bina, hostels
):
    got = approved(client, warden, anna)
    start(client, anna, got["id"])
    assert client.post("/outings", json={"destination": "Clock Tower"}, headers=bina).is_success
    booked(client, leaver(client, "chitra@geu.ac.in", "Chitra", hostels["A"]))

    def counts(headers) -> tuple:
        o = client.get("/admin/overview", headers=headers).json()
        return o["out_now"], o["overdue"], o["on_leave"], o["pending_leave"]

    assert counts(admin) == (1, 0, 1, 1)
    assert counts(warden) == (0, 0, 1, 1)  # Hostel A only
    # Overdue from leave is a safety case: it counts as overdue, no longer as on leave.
    db.execute(
        text(
            "UPDATE outings SET left_at = now() - interval '2 days', "
            "expected_return_at = now() - interval '1 minute' WHERE home_leave_id IS NOT NULL"
        )
    )
    db.commit()
    assert counts(admin) == (1, 1, 0, 1)


def test_register_lists_leave_only_while_late_and_not_back(
    client, db, on, admin, warden, anna, bina
):
    """Home leave has its own register (the Leave page): a leave outing is in the main
    Register only while it is late and not back, so every late student is still there."""
    got = approved(client, warden, anna)
    outing = start(client, anna, got["id"]).json()
    client.post("/outings", json={"destination": "Clock Tower"}, headers=bina)

    def listed(state: str) -> list[tuple]:
        r = client.get("/admin/outings", params={"state": state}, headers=admin)
        assert r.status_code == 200, r.text
        return sorted((o["name"], (o["home_leave"] or {}).get("id")) for o in r.json())

    def late_today() -> list[str]:
        r = client.get("/admin/late-today", headers=admin)
        assert r.status_code == 200, r.text
        return sorted(o["name"] for o in r.json())

    def counts() -> tuple:
        o = client.get("/admin/overview", headers=admin).json()
        return o["out_now"], o["overdue"], o["on_leave"]

    # Away and not due: on the Leave page only.
    assert listed("leave") == [("Anna", got["id"])]
    assert listed("out") == [("Bina", None)]
    assert listed("all") == [("Bina", None)]
    assert listed("overdue") == []
    assert counts() == (1, 0, 1)
    # Late and not back: in the Register again, with the Home leave mark. Just due, and on today's
    # IST date even when the suite runs across midnight (Late today counts from midnight IST).
    db.execute(
        text(
            "UPDATE outings SET left_at = now() - interval '2 days', "
            f"expected_return_at = {JUST_DUE_TODAY_SQL} WHERE home_leave_id IS NOT NULL"
        )
    )
    db.commit()
    assert listed("all") == [("Anna", got["id"]), ("Bina", None)]
    assert listed("overdue") == [("Anna", got["id"])]
    assert listed("leave") == [("Anna", got["id"])]
    assert late_today() == ["Anna"]
    assert counts() == (1, 1, 0)
    # Back (late): in none of them, nor in Back today.
    r = client.post(
        f"/admin/outings/{outing['id']}/correction",
        json={"kind": "return", "returned_at": datetime.now(UTC).isoformat(), "reason": "Back"},
        headers=warden,
    )
    assert r.status_code == 200, r.text
    assert listed("all") == [("Bina", None)]
    assert listed("overdue") == listed("leave") == listed("back") == []
    assert late_today() == []


def test_leave_rows_carry_their_outing_as_a_register_row(
    client, db, on, admin, gate, warden, anna, hostels
):
    got = approved(client, warden, anna)
    [row] = waiting(client, warden, "booked")
    assert row["outing"] is None
    assert scan(client, anna, gate, purpose="leave").status_code == 200
    [row] = waiting(client, warden, "away")
    outing = row["outing"]
    assert (outing["id"], outing["out_via"], outing["out_gate"]) == (
        row["outing_id"],
        "gate",
        GATE["name"],
    )
    assert outing["home_leave"] == brief(got)
    assert (outing["returned_at"], outing["late_minutes"], outing["hostel"]) == (
        None,
        0,
        "Hostel A",
    )
    assert datetime.fromisoformat(outing["left_at"]) <= datetime.now(UTC)
    db.execute(
        text(
            "UPDATE outings SET left_at = now() - interval '2 days', "
            "expected_return_at = now() - interval '30 minutes'"
        )
    )
    db.commit()
    [row] = waiting(client, warden, "away")
    assert (row["outing"]["status"], row["outing"]["late_minutes"]) == ("overdue", 30)
    # The same on every route that answers a leave row: a decision, the record's Leave tab.
    anna_id = user_id(client, admin, "anna@geu.ac.in")
    [mine] = client.get(f"/admin/students/{anna_id}/leave", headers=warden).json()["items"]
    assert mine["outing"]["id"] == row["outing_id"]
    other = booked(client, leaver(client, "chitra@geu.ac.in", "Chitra", hostels["A"]))
    assert decide(client, warden, other["id"]).json()["outing"] is None


def test_leave_views_filter_by_hostel(client, db, on, head, warden, anna, bina, hostels):
    a, b = booked(client, anna), booked(client, bina)

    def ids(headers, **params) -> list[str] | int:
        r = client.get("/admin/leave", params=params, headers=headers)
        return [x["id"] for x in r.json()] if r.status_code == 200 else r.status_code

    assert sorted(ids(head)) == sorted([a["id"], b["id"]])
    assert ids(head, hostel_id=hostels["A"]) == [a["id"]]
    assert ids(head, hostel_id=hostels["B"], view="waiting") == [b["id"]]
    assert ids(head, hostel_id=hostels["B"], view="booked") == []
    assert ids(warden, hostel_id=hostels["A"]) == [a["id"]]
    r = client.get("/admin/leave", params={"hostel_id": hostels["B"]}, headers=warden)
    assert (r.status_code, r.json()) == (404, {"detail": "Not found"})
    assert ids(warden, hostel_id=str(uuid.uuid4())) == 404
    # Staff of every hostel: an unknown id is a 404 too.
    r = client.get("/admin/leave", params={"hostel_id": str(uuid.uuid4())}, headers=head)
    assert (r.status_code, r.json()) == (404, {"detail": "Not found"})


def past_page(client, headers, **params):
    return client.get("/admin/leave/past", params=params, headers=headers)


def test_past_leave_pages_newest_closed_first_without_splitting_ties(
    client, db, on, head, warden, anna, bina, hostels
):
    cancelled_ = booked(client, anna, start=5)
    client.delete(f"/leave/{cancelled_['id']}", headers=anna)
    tied = [booked(client, anna, start=0)["id"]]
    for email, name in (("chitra", "Chitra"), ("dia", "Dia"), ("ema", "Ema")):
        headers = leaver(client, f"{email}@geu.ac.in", name, hostels["A"])
        tied.append(booked(client, headers, start=0)["id"])
    db.execute(text("UPDATE home_leaves SET start_day = start_day - 1 WHERE closed_at IS NULL"))
    db.commit()
    run_sweep(client, None)  # all four expire together: one closed_at
    last = booked(client, bina)
    client.delete(f"/leave/{last['id']}", headers=bina)
    booked(client, anna, start=6)  # open: not past
    newest_first = [last["id"], *sorted(tied, reverse=True), cancelled_["id"]]

    r = past_page(client, head)
    assert r.status_code == 200, r.text
    assert [x["id"] for x in r.json()["items"]] == newest_first
    assert r.json()["next_before"] is None
    # A page never ends inside a tie, so it can be longer than the limit.
    first = past_page(client, head, limit=2).json()
    assert [x["id"] for x in first["items"]] == newest_first[:5]
    again = past_page(client, head, limit=2, before=first["next_before"]).json()
    assert ([x["id"] for x in again["items"]], again["next_before"]) == ([cancelled_["id"]], None)
    one = past_page(client, head, limit=1).json()
    assert [x["id"] for x in one["items"]] == [last["id"]]
    assert datetime.fromisoformat(one["next_before"]).utcoffset() == timedelta(hours=5, minutes=30)
    # The warden: Hostel A only. Dates are the start day.
    assert [x["id"] for x in past_page(client, warden).json()["items"]] == newest_first[1:]
    yesterday = (today() - timedelta(days=1)).isoformat()
    on_day = past_page(client, head, **{"from": yesterday, "to": yesterday}).json()["items"]
    assert [x["id"] for x in on_day] == newest_first[1:5]
    later = past_page(client, head, **{"from": today().isoformat()}).json()["items"]
    assert [x["id"] for x in later] == [last["id"], cancelled_["id"]]
    only_b = past_page(client, head, hostel_id=hostels["B"]).json()["items"]
    assert [x["id"] for x in only_b] == [last["id"]]


def test_past_leave_refuses_bad_filters(client, db, on, head, warden, hostels):
    def refused(**params) -> tuple:
        r = past_page(client, warden, **params)
        return r.status_code, r.json()["detail"]

    assert refused(**{"from": "1999-12-31"}) == (422, "Choose real dates")
    assert refused(**{"from": "2026-12-10", "to": "2026-12-01"}) == (
        422,
        "The end date is before the start date",
    )
    assert refused(hostel_id=hostels["B"]) == (404, "Not found")
    r = past_page(client, head, hostel_id=str(uuid.uuid4()))
    assert (r.status_code, r.json()) == (404, {"detail": "Not found"})
    assert past_page(client, warden, limit=0).status_code == 422
    assert past_page(client, warden, limit=101).status_code == 422
    assert past_page(client, warden, before="not-a-time").status_code == 422


LEAVE_CSV_HEADER = [
    "Student",
    "Roll number",
    "Hostel",
    "Email",
    "Destination",
    "Start day",
    "Return day",
    "Nights",
    "Return day first booked",
    "Status",
    "Decided by",
    "Decided (IST)",
    "Called parent",
    "Left (IST)",
    "Left through",
    "Due back (IST)",
    "Back (IST)",
    "Came back through",
    "Minutes late",
    "Corrected by office",
]


def leave_csv(client, headers, start: date, end: date, **params):
    query = {"from": start.isoformat(), "to": end.isoformat(), **params}
    return client.get("/admin/leave/register.csv", params=query, headers=headers)


def csv_rows(r) -> list[dict]:
    assert r.status_code == 200, r.text
    assert r.text.startswith("\ufeff")
    rows = list(csv.reader(io.StringIO(r.text.lstrip("\ufeff"))))
    assert rows[0] == LEAVE_CSV_HEADER
    return [dict(zip(rows[0], row, strict=True)) for row in rows[1:]]


def test_leave_register_csv_has_one_row_per_leave_with_its_status(
    client, db, on, head, warden, anna, bina, hostels
):
    def someone(name: str) -> dict:
        return leaver(client, f"{name.lower()}@geu.ac.in", name, hostels["A"])

    def outing_of(leave_id: str) -> str:
        return db.execute(
            text("SELECT id::text FROM outings WHERE home_leave_id = :i"), {"i": leave_id}
        ).scalar_one()

    back_from_leave(client, db, warden, someone("Ontime"))
    late_back = back_from_leave(client, db, warden, someone("Lateback"))
    db.execute(
        text(
            "UPDATE outings SET left_at = returned_at - interval '2 days', "
            "expected_return_at = returned_at - interval '45 minutes' WHERE home_leave_id = :i"
        ),
        {"i": late_back["id"]},
    )
    db.commit()
    booked(client, anna, start=1)
    approved(client, warden, someone("Booked"), start=1)
    away_who = someone("Away")
    away = approved(client, warden, away_who, start=0)
    start(client, away_who, away["id"])
    late_who = someone("Latenow")
    late_now = approved(client, warden, late_who, start=0)
    start(client, late_who, late_now["id"])
    db.execute(
        text(
            "UPDATE outings SET left_at = now() - interval '2 days', "
            "expected_return_at = now() - interval '30 minutes' WHERE home_leave_id = :i"
        ),
        {"i": late_now["id"]},
    )
    db.commit()
    declined_ = booked(client, someone("Declined"), start=2)
    decide(client, warden, declined_["id"], approve=False, note="Exams")
    cancel_who = someone("Cancelled")
    cancelled_ = booked(client, cancel_who, start=2)
    client.delete(f"/leave/{cancelled_['id']}", headers=cancel_who)
    expired = booked(client, someone("Expired"), start=0)
    db.execute(
        text("UPDATE home_leaves SET start_day = start_day - 1 WHERE id = :i"), {"i": expired["id"]}
    )
    db.commit()
    run_sweep(client, None)
    tap_who = someone("Tapped")
    tapped = approved(client, warden, tap_who, start=0)
    start(client, tap_who, tapped["id"])
    r = client.post(
        f"/admin/outings/{outing_of(tapped['id'])}/correction",
        json={"kind": "cancel", "reason": "Tapped by mistake"},
        headers=warden,
    )
    assert r.status_code == 200, r.text
    booked(client, bina, start=1)  # Hostel B

    first, last = today() - timedelta(days=1), today() + timedelta(days=3)
    r = leave_csv(client, warden, first, last)
    assert r.headers["content-type"] == "text/csv; charset=utf-8"
    assert r.headers["cache-control"] == "private, no-store"
    assert r.headers["content-disposition"] == (
        f'attachment; filename="home-leave-{first}-to-{last}.csv"'
    )
    rows = {row["Student"]: row for row in csv_rows(r)}
    assert {name: row["Status"] for name, row in rows.items()} == {
        "Ontime": "Back on time",
        "Lateback": "Back late",
        "Anna": "Waiting",
        "Booked": "Booked",
        "Away": "Away",
        "Latenow": "Late, not back",
        "Declined": "Declined",
        "Cancelled": "Cancelled by student",
        "Expired": "Expired",
        "Tapped": "Cancelled (mistaken tap)",
    }  # the warden: Hostel A only
    anna_row = rows["Anna"]
    assert (anna_row["Hostel"], anna_row["Email"], anna_row["Destination"]) == (
        "Hostel A",
        "anna@geu.ac.in",
        "Dehradun",
    )
    assert (anna_row["Start day"], anna_row["Nights"], anna_row["Left (IST)"]) == (
        (today() + timedelta(days=1)).isoformat(),
        "2",
        "",
    )
    assert all(anna_row[c] == "" for c in LEAVE_CSV_HEADER[13:])  # never started
    assert (rows["Declined"]["Decided by"], rows["Declined"]["Called parent"]) == (
        "Warden A",
        "No",
    )
    assert rows["Declined"]["Decided (IST)"] != ""
    late = rows["Lateback"]
    assert (late["Left through"], late["Came back through"], late["Minutes late"]) == (
        "App or website",
        "Hostel office",
        "45",
    )
    assert late["Corrected by office"] == "Yes" and int(rows["Latenow"]["Minutes late"]) >= 30
    assert (rows["Away"]["Back (IST)"], rows["Away"]["Corrected by office"]) == ("", "No")
    tap = rows["Tapped"]
    assert (tap["Back (IST)"], tap["Came back through"], tap["Minutes late"]) == ("", "", "")
    assert tap["Left (IST)"] != "" and tap["Corrected by office"] == "Yes"
    # Ordered by start day, then when booked.
    order = [row["Start day"] for row in csv_rows(r)]
    assert order == sorted(order)
    # Head warden: every hostel; one hostel on asking.
    assert len(csv_rows(leave_csv(client, head, first, last))) == 11
    only_b = csv_rows(leave_csv(client, head, first, last, hostel_id=hostels["B"]))
    assert [row["Student"] for row in only_b] == ["Bina"]


def test_leave_register_csv_neutralises_typed_cells_and_keeps_deleted_names(
    client, db, on, warden, anna
):
    back_from_leave(client, db, warden, anna)
    db.execute(text("UPDATE home_leaves SET destination = '=HYPERLINK(1)'"))
    db.commit()
    assert delete_account(client, anna).status_code == 204
    day = today()
    [row] = csv_rows(leave_csv(client, warden, day, day))
    assert row["Destination"] == "'=HYPERLINK(1)"
    assert (row["Student"], row["Email"], row["Status"]) == (
        "Anna (deleted account)",
        "",
        "Back on time",
    )


def test_leave_register_csv_refuses_bad_ranges(client, db, on, head, warden, hostels):
    def refused(start: date, end: date, **params) -> tuple:
        r = leave_csv(client, warden, start, end, **params)
        return r.status_code, r.json()["detail"]

    day = today()
    assert refused(day, day + timedelta(days=92)) == (422, "Choose a range of at most 92 days")
    assert leave_csv(client, warden, day, day + timedelta(days=91)).status_code == 200
    assert refused(day, day - timedelta(days=1)) == (422, "Choose a range of at most 92 days")
    assert refused(date(1999, 12, 31), date(2000, 1, 2)) == (422, "Choose real dates")
    assert refused(day, day, hostel_id=hostels["B"]) == (404, "Not found")
    r = leave_csv(client, head, day, day, hostel_id=str(uuid.uuid4()))
    assert (r.status_code, r.json()) == (404, {"detail": "Not found"})
    r = client.get("/admin/leave/register.csv", params={"from": day.isoformat()}, headers=warden)
    assert r.status_code == 422


def test_register_csv_leaves_out_home_leave(client, db, on, admin, warden, anna, bina):
    got = approved(client, warden, anna)
    start(client, anna, got["id"])
    client.post("/outings", json={"destination": "Clock Tower"}, headers=bina)

    def names() -> list[str]:
        day = today().isoformat()
        r = client.get("/admin/outings.csv", params={"from": day, "to": day}, headers=admin)
        assert r.status_code == 200, r.text
        return [row.split(",")[0] for row in r.text.lstrip("\ufeff").splitlines()[1:]]

    assert names() == ["Bina"]
    db.execute(
        text(
            "UPDATE outings SET left_at = now() - interval '1 hour', "
            "expected_return_at = now() - interval '5 minutes' WHERE home_leave_id IS NOT NULL"
        )
    )
    db.commit()
    assert names() == ["Bina"]  # late or not


# ---------- lateness: the office moves the end day ----------


def end_day(client, headers, leave_id: str, day: date, **extra):
    return client.post(
        f"/admin/leave/{leave_id}/end-day",
        json={"end_day": day.isoformat(), **extra},
        headers=headers,
    )


def titles(push, token: str) -> list[str]:
    return [m.title for tokens, m in push.outbox if token in tokens]


def away_two_days(db, late_by: timedelta, alerted_ago: timedelta | None = None) -> None:
    """The started leave began two days ago and ends today; its outing is `late_by` past due
    (and the late alert went `alerted_ago`, if given)."""
    db.execute(text("UPDATE home_leaves SET start_day = start_day - 2, end_day = end_day - 2"))
    db.execute(
        text(
            "UPDATE outings SET left_at = now() - interval '2 days', "
            "expected_return_at = now() - :late, "
            "overdue_notified_at = now() - CAST(:ago AS interval)"
        ),
        {"late": late_by, "ago": alerted_ago},
    )
    db.commit()


def test_late_from_leave_alerts_then_escalates_at_night(client, db, push, on, warden, anna):
    """The late alert and the escalation run at any hour for a leave, as for any outing."""
    register_token(client, anna, ANNA_PHONE)
    got = approved(client, warden, anna, start=0, nights=2)
    start(client, anna, got["id"])
    away_two_days(db, timedelta(minutes=31))
    assert run_sweep(client, push).overdue_notified == 1
    # Among what was sent, not the last: in the morning reminder hours the same sweep also
    # sends "You're overdue from home leave".
    assert "Return overdue: 31 min" in titles(push, ANNA_PHONE)
    db.execute(text("UPDATE outings SET overdue_notified_at = now() - interval '11 minutes'"))
    db.commit()
    assert run_sweep(client, push).escalated == 1
    [e] = client.get("/admin/escalations", headers=warden).json()
    assert (e["name"], e["home_leave"]) == ("Anna", True)


def test_end_day_change_moves_due_and_rearms_late_alert(client, db, push, on, warden, anna):
    register_token(client, anna, ANNA_PHONE)
    got = approved(client, warden, anna, start=0, nights=2)
    start(client, anna, got["id"])
    away_two_days(db, timedelta(minutes=31))
    assert run_sweep(client, push).overdue_notified == 1
    later = today() + timedelta(days=1)
    r = end_day(client, warden, got["id"], later)
    assert r.status_code == 200, r.text
    row = r.json()
    assert (row["end_day"], row["original_end_day"], row["phase"]) == (
        later.isoformat(),
        today().isoformat(),
        "away",
    )
    due = datetime.fromisoformat(row["expected_return_at"])
    assert (due.date(), due.strftime("%H:%M")) == (later, "23:59")  # that day's return-by
    assert audit(db)[-1] == (
        "leave:end-day",
        f"anna@geu.ac.in (Anna): {today().isoformat()} -> {later.isoformat()}",
    )
    [m] = [m for tokens, m in push.outbox if m.title == "Leave dates changed"]
    moved_to = f"11:59 PM, {home_leave.day_text(later)}"
    assert m.body == f"The hostel office moved your return to {moved_to}."
    assert db.execute(text("SELECT overdue_notified_at FROM outings")).scalar_one() is None
    assert client.get("/leave", headers=anna).json()["open"]["end_day"] == later.isoformat()
    # Late again from the new time: a new late alert reaches the phone, not a duplicate key.
    db.execute(text("UPDATE outings SET expected_return_at = now() - interval '45 minutes'"))
    db.commit()
    assert run_sweep(client, push).overdue_notified == 1
    assert titles(push, ANNA_PHONE).count("Return overdue: 31 min") == 1
    assert titles(push, ANNA_PHONE).count("Return overdue: 45 min") == 1
    # The same day again changes nothing (no audit, no message).
    before = len(audit(db))
    assert end_day(client, warden, got["id"], later).status_code == 200
    assert len(audit(db)) == before


def test_end_day_change_beyond_15_nights_refused(client, db, on, warden, anna):
    got = approved(client, warden, anna, start=1, nights=2)
    first = today() + timedelta(days=1)
    r = end_day(client, warden, got["id"], first + timedelta(days=16))
    assert (r.status_code, r.json()["detail"]) == (422, "Home leave is at most 15 nights.")
    r = end_day(client, warden, got["id"], first)
    assert r.status_code == 422 and "at least 1 night" in r.json()["detail"]
    r = end_day(client, warden, got["id"], first + timedelta(days=15))
    assert (r.status_code, r.json()["nights"], r.json()["phase"]) == (200, 15, "booked")
    # Once away, not to a day already gone.
    db.execute(text("UPDATE home_leaves SET start_day = :d, end_day = :d + 2"), {"d": today()})
    db.commit()
    assert start(client, anna, got["id"]).status_code == 201
    db.execute(text("UPDATE home_leaves SET start_day = :d - 3, end_day = :d + 1"), {"d": today()})
    db.commit()
    r = end_day(client, warden, got["id"], today() - timedelta(days=1))
    assert (r.status_code, r.json()["detail"]) == (422, "The return day has already passed.")
    assert end_day(client, warden, got["id"], today()).status_code == 200


def test_a_booked_leaves_end_day_cannot_move_to_today_or_earlier(
    client, db, push, on, warden, anna
):
    """Booked and not started, its start day gone by: it starts only before its end day, so
    an end day of today or earlier would leave it to expire, with the student told it moved."""
    got = approved(client, warden, anna, start=0, nights=3)
    db.execute(text("UPDATE home_leaves SET start_day = :d - 2, end_day = :d + 2"), {"d": today()})
    db.commit()
    register_token(client, anna, ANNA_PHONE)
    push.outbox.clear()
    before = audit(db)
    for day in (today(), today() - timedelta(days=1)):
        r = end_day(client, warden, got["id"], day)
        assert (r.status_code, r.json()["detail"]) == (
            422,
            "This leave hasn't started. Pick a return day after today.",
        )
    assert db.execute(text("SELECT end_day FROM home_leaves")).scalar_one() == today() + timedelta(
        days=2
    )
    assert audit(db) == before and titles(push, ANNA_PHONE) == []  # nothing saved, nobody told
    r = end_day(client, warden, got["id"], today() + timedelta(days=1))
    assert (r.status_code, r.json()["phase"]) == (200, "booked")
    assert start(client, anna, got["id"]).status_code == 201  # still startable today


def test_a_booked_leave_already_ending_today_can_be_sent_its_own_end_day(
    client, db, on, warden, anna
):
    """The same end day again changes nothing, as ever: also for one the sweep is about to
    close."""
    got = approved(client, warden, anna, start=0, nights=1)
    db.execute(text("UPDATE home_leaves SET start_day = :d - 1, end_day = :d"), {"d": today()})
    db.commit()
    assert end_day(client, warden, got["id"], today()).status_code == 200


def test_end_day_change_resolves_open_escalation(client, db, push, on, warden, anna):
    got = approved(client, warden, anna, start=0, nights=2)
    start(client, anna, got["id"])
    away_two_days(db, timedelta(minutes=41), alerted_ago=timedelta(minutes=11))
    assert run_sweep(client, push).escalated == 1
    r = end_day(client, warden, got["id"], today() + timedelta(days=1), note="Bus cancelled")
    assert r.status_code == 200, r.text
    escalation = db.execute(
        text("SELECT resolved_at IS NOT NULL, resolved_by IS NOT NULL, note FROM escalations")
    ).one()
    assert tuple(escalation) == (True, True, "Leave end date changed by the office: Bus cancelled")
    moved = f"{today().isoformat()} -> {(today() + timedelta(days=1)).isoformat()}"
    assert audit(db)[-2:] == [
        ("leave:end-day", f"anna@geu.ac.in (Anna): {moved}"),
        ("escalation:resolve", "anna@geu.ac.in (Anna)"),  # as resolving it by hand is
    ]
    # A second overstay: the late alert fires again, but no second escalation (one per outing).
    db.execute(
        text(
            "UPDATE outings SET expected_return_at = now() - interval '41 minutes', "
            "overdue_notified_at = NULL"
        )
    )
    db.commit()
    assert run_sweep(client, push).overdue_notified == 1
    db.execute(text("UPDATE outings SET overdue_notified_at = now() - interval '11 minutes'"))
    db.commit()
    assert run_sweep(client, push).escalated == 0


def test_end_day_change_to_a_return_time_already_gone_is_refused(
    client, db, push, on, warden, anna
):
    """Due back yesterday and escalated: moving the end day to today, after today's return-by,
    would leave them still late with the escalation closed for good (one per outing)."""
    got = approved(client, warden, anna, start=0, nights=1)
    start(client, anna, got["id"])
    away_two_days(db, timedelta(minutes=41), alerted_ago=timedelta(minutes=11))  # ended yesterday
    assert run_sweep(client, push).escalated == 1
    set_rules(db, "closed")  # today's return-by was a few minutes ago
    r = end_day(client, warden, got["id"], today())
    assert (r.status_code, r.json()["detail"]) == (422, "That return time has already passed.")
    assert db.execute(text("SELECT resolved_at FROM escalations")).scalar_one() is None
    assert [a for a, _ in audit(db) if a == "leave:end-day"] == []


def test_end_day_change_brings_the_new_end_days_reminder(client, db, on, warden, anna):
    got = approved(client, warden, anna, start=0, nights=2)
    start(client, anna, got["id"])
    end, later = today() + timedelta(days=2), today() + timedelta(days=3)
    away_due(db, ist_at(end, 21, 30))
    assert sweep_at(client, ist_at(end, 9, 30)) == 1
    assert end_day(client, warden, got["id"], later).status_code == 200
    assert sweep_at(client, ist_at(later, 9, 30)) == 1  # a second one, for the new day
    assert queued(db, "leave_due") == [
        (f"leave-due:{got['id']}:{later.isoformat()}", "anna@geu.ac.in")
    ]
    assert cancelled(db) == ["leave_due"]  # the old day's, given up


def test_end_day_moves_are_limited_per_leave(client, db, on, head, warden, anna):
    """Each move messages the student, so moving it back and forth can't flood them (audit
    run-21 NV-2): a few moves an hour per leave, whoever makes them. A refused move changes
    nothing, and the same day again (a no-op) doesn't count."""
    got = approved(client, warden, anna, start=1, nights=2)
    first = today() + timedelta(days=1)
    for _ in range(home_leave_api.LEAVE_END_MOVES.max_hits + 1):  # refused moves give it back
        r = end_day(client, warden, got["id"], first + timedelta(days=16))
        assert r.status_code == 422, r.text
    days = [first + timedelta(days=n) for n in (3, 2)]
    for n in range(home_leave_api.LEAVE_END_MOVES.max_hits):
        assert end_day(client, warden, got["id"], days[n % 2]).status_code == 200
        assert end_day(client, warden, got["id"], days[n % 2]).status_code == 200  # no-op
    last = days[(home_leave_api.LEAVE_END_MOVES.max_hits - 1) % 2]
    other = days[home_leave_api.LEAVE_END_MOVES.max_hits % 2]
    for who in (warden, head):  # per leave, not per staff member
        r = end_day(client, who, got["id"], other)
        assert r.status_code == 429, r.text
    assert client.get("/leave", headers=anna).json()["open"]["end_day"] == last.isoformat()
    moves = [a for a, _ in audit(db) if a == "leave:end-day"]
    assert len(moves) == home_leave_api.LEAVE_END_MOVES.max_hits
    sent = db.execute(
        text("SELECT count(*) FROM alert_outbox WHERE kind = 'leave_end_changed'")
    ).scalar_one()
    assert sent == home_leave_api.LEAVE_END_MOVES.max_hits


def _commit_a_move_after_the_pre_read(monkeypatch, db, leave_id: str, day: date) -> None:
    """Another request's move to `day` commits after this request read the end day but before it
    locks the row (audit run-25 NV: end-move-limit-decided-on-unlocked-read)."""
    original = home_leave_api._change_end

    async def racing(session, staff, lid, body, now):
        db.execute(
            text("UPDATE home_leaves SET end_day = :d WHERE id = :id"),
            {"d": day, "id": leave_id},
        )
        db.commit()
        return await original(session, staff, lid, body, now)

    monkeypatch.setattr(home_leave_api, "_change_end", racing)


def _end_moves_counted(db) -> int:
    return db.execute(
        text("SELECT count(*) FROM rate_limit_hits WHERE scope = 'leave-end:leave'")
    ).scalar_one()


def test_a_move_saved_after_a_stale_read_still_counts(monkeypatch, client, db, on, warden, anna):
    """The end day read before the row lock can be stale: it looked like the same day again (no
    hit), but a move committed in between, so this request moves it back. That move is counted."""
    got = approved(client, warden, anna, start=1, nights=2)
    first = today() + timedelta(days=1)
    original_end = first + timedelta(days=2)
    _commit_a_move_after_the_pre_read(monkeypatch, db, got["id"], first + timedelta(days=3))
    r = end_day(client, warden, got["id"], original_end)  # looks like a no-op when read
    assert r.status_code == 200, r.text
    assert r.json()["end_day"] == original_end.isoformat()  # saved: it moved back
    assert _end_moves_counted(db) == 1


def test_a_stale_no_op_read_cannot_save_a_move_past_the_limit(
    monkeypatch, client, db, on, warden, anna
):
    got = approved(client, warden, anna, start=1, nights=2)
    first = today() + timedelta(days=1)
    days = [first + timedelta(days=n) for n in (3, 2)]
    for n in range(home_leave_api.LEAVE_END_MOVES.max_hits):
        assert end_day(client, warden, got["id"], days[n % 2]).status_code == 200
    last = days[(home_leave_api.LEAVE_END_MOVES.max_hits - 1) % 2]
    racing_day = first + timedelta(days=4)
    _commit_a_move_after_the_pre_read(monkeypatch, db, got["id"], racing_day)
    r = end_day(client, warden, got["id"], last)  # the same day again, as read
    assert r.status_code == 429, r.text
    assert client.get("/leave", headers=anna).json()["open"]["end_day"] == racing_day.isoformat()
    moves = [a for a, _ in audit(db) if a == "leave:end-day"]
    assert len(moves) == home_leave_api.LEAVE_END_MOVES.max_hits  # nothing saved, nothing sent
    assert _end_moves_counted(db) == home_leave_api.LEAVE_END_MOVES.max_hits


def test_end_day_needs_an_approved_open_leave_in_scope(
    client, db, on, gate, head, warden, anna, bina
):
    later = today() + timedelta(days=5)
    waiting_one = booked(client, anna)
    r = end_day(client, warden, waiting_one["id"], later)
    assert r.status_code == 409, r.text  # not approved
    assert end_day(client, anna, waiting_one["id"], later).status_code == 403  # students
    client.delete(f"/leave/{waiting_one['id']}", headers=anna)
    assert end_day(client, warden, waiting_one["id"], later).status_code == 409  # closed
    other = approved(client, head, bina)
    assert end_day(client, warden, other["id"], later).status_code == 404  # Hostel B's
    assert end_day(client, warden, str(uuid.uuid4()), later).status_code == 404
    assert end_day(client, head, other["id"], later).status_code == 200  # any hostel
    # Back from leave: closed, so nothing to move.
    got = approved(client, warden, anna, start=0)
    scan(client, anna, gate, purpose="leave")
    age_scans(db)
    scan(client, anna, gate)
    assert end_day(client, warden, got["id"], later).status_code == 409
    assert [a for a, _ in audit(db) if a == "leave:end-day"] == ["leave:end-day"]


# ---------- the sweep: expiry, approval reminders, the 9 AM reminders ----------


def ist_at(day: date, hour: int, minute: int = 0) -> datetime:
    return datetime.combine(day, time(hour, minute), tzinfo=IST)


def test_one_failing_leave_step_does_not_stop_the_others(
    client, db, push, on, warden, anna, bina, monkeypatch
):
    """Each part of the leave sweep (expiry, approval reminders, end-day and overdue reminders)
    is undone alone when it fails, and the failure is reported (audit run-21 hardening)."""
    booked(client, anna, start=1)
    gone = booked(client, bina, start=1)  # its start day passes: only expiry may touch it
    db.execute(text("UPDATE home_leaves SET created_at = now() - interval '2 days'"))
    shift = "UPDATE home_leaves SET start_day = start_day - 3, end_day = end_day - 3 WHERE id = :i"
    db.execute(text(shift), {"i": gone["id"]})
    db.commit()

    async def broken(*args, **kwargs):
        raise RuntimeError("expiry blew up")

    monkeypatch.setattr(alerts, "_expire_leaves", broken)
    run_sweep(client, push)
    reminded = dict(
        db.execute(text("SELECT id::text, reminded_at IS NOT NULL FROM home_leaves")).all()
    )
    # The approval reminder still went, but not for a leave it's too late to approve.
    assert reminded == {next(i for i in reminded if i != gone["id"]): True, gone["id"]: False}
    where = db.execute(text("SELECT route FROM error_reports")).scalars().all()
    assert where == ["sweep: home leave expiry"]


def sweep_at(client, when: datetime) -> int:
    """The sweep's leave step at a chosen moment (the whole sweep runs at the real time)."""

    async def run() -> int:
        async with client.app.state.sessionmaker() as session:
            row = await session.get(CampusSettings, 1)
            done = await alerts.leave_sweep(
                session,
                when,
                await alerts.timings(session),
                "https://lumiback.test",
                enabled=bool(row and row.leave_enabled),
            )
            await session.commit()
            return done

    return client.portal.call(run)


def queued(db, kind: str) -> list[tuple[str, str | None]]:
    """(key, recipient email) of each alert of this kind not given up, oldest first."""
    return [
        tuple(r)
        for r in db.execute(
            text(
                "SELECT a.key, u.email FROM alert_outbox a LEFT JOIN users u ON u.id = a.user_id "
                "WHERE a.kind = :k AND a.failed_at IS NULL ORDER BY a.id"
            ),
            {"k": kind},
        )
    ]


def cancelled(db) -> list[str]:
    return sorted(
        db.execute(text("SELECT kind FROM alert_outbox WHERE last_error = 'cancelled'")).scalars()
    )


def leave_asked_ago(db, minutes: int) -> None:
    db.execute(
        text("UPDATE home_leaves SET created_at = now() - make_interval(mins => :m)"),
        {"m": minutes},
    )
    db.commit()


def test_pending_reminded_then_backed_up_to_head_wardens(client, db, push, on, warden, head, anna):
    register_token(client, warden, WARDEN_PHONE)
    booked(client, anna, start=5)
    push.outbox.clear()
    leave_asked_ago(db, 10)
    assert run_sweep(client, push).leave_swept == 0
    leave_asked_ago(db, 16)
    assert run_sweep(client, push).leave_swept == 1
    assert [(t, m.title, m.body, m.url) for t, m in push.outbox] == [
        (
            [WARDEN_PHONE],
            "Leave request waiting",
            "Anna is waiting for a decision on home leave.",
            "/office/leave",
        )
    ]
    assert run_sweep(client, push).leave_swept == 0  # once
    leave_asked_ago(db, 23 * 60)
    assert run_sweep(client, push).leave_swept == 0
    leave_asked_ago(db, 24 * 60 + 1)
    assert run_sweep(client, push).leave_swept == 1
    # The head warden has no app: emailed, without the student's name.
    mail = [
        m
        for m in client.app.state.mailer.outbox
        if m.to == "head@geu.ac.in" and "home leave" in m.subject
    ]
    assert [m.subject for m in mail] == ["Lumiback: a home leave request needs a backup decision"]
    assert "Anna" not in mail[0].body and "https://lumiback.test/admin/leave" in mail[0].body
    assert [email for _, email in queued(db, "leave_backup")] == ["head@geu.ac.in"]
    assert run_sweep(client, push).leave_swept == 0
    rows = waiting(client, head)
    assert [x["waiting_on"] for x in rows] == ["head_office"]


def test_backup_comes_the_day_before_the_start(client, db, push, on, warden, head, anna):
    """Spec Q6: after 24 hours or the day before the start, whichever comes first, a fixed
    rule. Starting tomorrow: the head wardens are told at the next sweep."""
    register_token(client, head, "ExponentPushToken[headPhone00001]")
    booked(client, anna, start=1)
    leave_asked_ago(db, 2)
    run_sweep(client, push)
    [m] = [m for _, m in push.outbox if m.title == "Backup decision needed"]
    assert m.body == "Anna's home leave has waited 2 min. Approve or decline in Leave."


def test_no_backup_before_the_day_before_the_start(client, db, push, on, warden, head, anna):
    booked(client, anna, start=2)
    leave_asked_ago(db, 2)
    run_sweep(client, push)
    assert queued(db, "leave_backup") == []
    assert sweep_at(client, ist_at(today() + timedelta(days=1), 0, 5)) == 1
    assert [email for _, email in queued(db, "leave_backup")] == ["head@geu.ac.in"]


def test_backup_skips_head_wardens_already_deciders(client, db, push, on, head, bina):
    """Hostel B has no warden: its leaves already go to the head wardens, so the backup
    notice has nobody else to tell."""
    head_phone = "ExponentPushToken[headPhone00001]"
    register_token(client, head, head_phone)
    booked(client, bina, start=5)
    push.outbox.clear()
    leave_asked_ago(db, 24 * 60 + 1)
    assert run_sweep(client, push).leave_swept == 1
    assert titles(push, head_phone) == ["Leave request waiting"]
    assert queued(db, "leave_backup") == []
    assert db.execute(text("SELECT backup_notified_at IS NOT NULL FROM home_leaves")).scalar_one()


def test_approval_reminders_go_while_flag_off(client, db, push, on, warden, anna):
    register_token(client, warden, WARDEN_PHONE)
    booked(client, anna, start=5)
    push.outbox.clear()
    leave_on(db, False)
    leave_asked_ago(db, 16)
    assert run_sweep(client, push).leave_swept == 1
    assert [(t, m.title) for t, m in push.outbox] == [([WARDEN_PHONE], "Leave request waiting")]
    assert db.execute(text("SELECT reminded_at FROM home_leaves")).scalar_one() is not None


def test_expiry_while_off_does_not_say_book_again(client, db, on, head, anna, bina):
    """Booking is closed while off, so the expiry news drops "Book again" (push and email)."""
    never = booked(client, anna, start=0)
    unused = approved(client, head, bina, start=0, nights=1)
    db.execute(text("UPDATE home_leaves SET start_day = start_day - 1, end_day = end_day - 1"))
    db.commit()
    leave_on(db, False)
    assert run_sweep(client, None).leave_swept == 2
    day = home_leave.day_text
    rows = db.execute(text("SELECT key, payload FROM alert_outbox WHERE kind = 'leave_expired'"))
    sent = dict(rows.all())
    first = sent[f"leave-expired:{never['id']}"]
    assert first["push"]["body"] == f"It wasn't approved before {day(today() - timedelta(1))}."
    assert "Book again" not in first["email"]["body"]
    second = sent[f"leave-expired:{unused['id']}"]
    assert second["push"]["body"] == f"It wasn't started before {day(today())}."
    assert "Book again" not in second["email"]["body"]


def test_expiry_while_on_says_book_again(client, db, on, anna):
    got = booked(client, anna, start=0)
    db.execute(text("UPDATE home_leaves SET start_day = start_day - 1"))
    db.commit()
    assert run_sweep(client, None).leave_swept == 1
    sent = payload(db, "leave_expired")
    assert sent["push"]["body"] == (
        f"It wasn't approved before {home_leave.day_text(today() - timedelta(1))}. "
        "Book again if you still need to go."
    )
    assert "Book again in Lumiback if you still need to go." in sent["email"]["body"]
    assert sent["push"]["tag"] == f"leave:{got['id']}"


def test_pending_expires_after_start_day(client, db, push, on, anna):
    register_token(client, anna, ANNA_PHONE)
    got = booked(client, anna, start=0, nights=3)
    # Today is still its start day: not expired. (The sweep may still count it: one starting
    # today or tomorrow gets the head wardens' backup alert at once, spec Q6.)
    run_sweep(client, push)
    assert leaves(db) == [("pending", False)]
    db.execute(text("UPDATE home_leaves SET start_day = start_day - 1"))
    db.commit()
    leave_on(db, False)  # expiry runs with the flag off too
    assert run_sweep(client, push).leave_swept == 1
    assert leaves(db) == [("expired", True)]
    yesterday = home_leave.day_text(today() - timedelta(days=1))
    [m] = [m for t, m in push.outbox if ANNA_PHONE in t]
    assert (m.title, m.body, m.tag) == (
        "Leave request expired",
        f"It wasn't approved before {yesterday}.",  # booking is closed: no "Book again"
        f"leave:{got['id']}",
    )
    assert run_sweep(client, push).leave_swept == 0
    leave_on(db)
    assert booked(client, anna)["status"] == "pending"  # another can be booked


def test_booked_expires_at_end_day(client, db, on, warden, anna):
    got = approved(client, warden, anna, start=1, nights=2)
    end = today() + timedelta(days=3)
    assert sweep_at(client, ist_at(end - timedelta(days=1), 23, 59)) == 0
    assert leaves(db) == [("approved", False)]
    assert sweep_at(client, ist_at(end, 0, 1)) == 1
    assert leaves(db) == [("expired", True)]
    assert queued(db, "leave_expired") == [(f"leave-expired:{got['id']}", "anna@geu.ac.in")]
    # A started leave never expires: its outing ends it.
    other = approved(client, warden, anna, start=0, nights=1)
    start(client, anna, other["id"])
    sweep_at(client, ist_at(today() + timedelta(days=2), 10))
    assert sorted(leaves(db)) == [("approved", False), ("expired", True)]


def away_due(db, due: datetime) -> None:
    """The started leave is due back at `due` (it left two days before)."""
    db.execute(
        text("UPDATE outings SET left_at = :due - interval '2 days', expected_return_at = :due"),
        {"due": due},
    )
    db.commit()


def test_end_day_9am_reminder_once(client, db, on, warden, anna):
    got = approved(client, warden, anna, start=0, nights=2)
    start(client, anna, got["id"])
    end = today() + timedelta(days=2)
    away_due(db, ist_at(end, 21, 30))
    assert sweep_at(client, ist_at(end - timedelta(days=1), 9, 30)) == 0  # not its end day
    assert sweep_at(client, ist_at(end, 9, 30)) == 1
    assert queued(db, "leave_due") == [
        (f"leave-due:{got['id']}:{end.isoformat()}", "anna@geu.ac.in")
    ]
    assert sweep_at(client, ist_at(end, 10, 30)) == 0  # once
    assert db.execute(text("SELECT due_reminded_at IS NOT NULL FROM home_leaves")).scalar_one()


def payload(db, kind: str) -> dict:
    return db.execute(
        text("SELECT payload FROM alert_outbox WHERE kind = :k"), {"k": kind}
    ).scalar_one()


def test_end_day_reminder_words(client, db, on, warden, anna):
    got = approved(client, warden, anna, start=0, nights=2)
    start(client, anna, got["id"])
    end = today() + timedelta(days=2)
    away_due(db, ist_at(end, 21, 30))
    sweep_at(client, ist_at(end, 9, 30))
    sent = payload(db, "leave_due")
    assert (sent["push"]["title"], sent["push"]["body"], sent["push"]["channel"]) == (
        "Home leave ends today",
        "Scan in at the gate by 9:30 PM. Delayed? Call the hostel office.",
        "return-reminders",
    )
    assert sent["email"]["to"] == "anna@geu.ac.in"


def test_no_reminder_before_9am_or_after_noon(client, db, on, warden, anna):
    got = approved(client, warden, anna, start=0, nights=2)
    start(client, anna, got["id"])
    end = today() + timedelta(days=2)
    away_due(db, ist_at(end, 21, 30))
    assert sweep_at(client, ist_at(end, 8, 59)) == 0
    assert sweep_at(client, ist_at(end, 12, 0)) == 0
    assert sweep_at(client, ist_at(end, 23, 0)) == 0  # overdue at night: no 9 AM reminder
    nxt = end + timedelta(days=1)
    assert sweep_at(client, ist_at(nxt, 8, 59)) == 0
    assert sweep_at(client, ist_at(nxt, 12, 1)) == 0
    assert queued(db, "leave_due") == queued(db, "leave_overdue") == []


def test_overdue_9am_reminder_daily_to_student_and_office(client, db, on, admin, warden, anna):
    got = approved(client, warden, anna, start=0, nights=2)
    start(client, anna, got["id"])
    end = today() + timedelta(days=2)
    away_due(db, ist_at(end, 21, 30))
    first, second = end + timedelta(days=1), end + timedelta(days=2)
    assert sweep_at(client, ist_at(first, 9, 0)) == 1
    assert sweep_at(client, ist_at(first, 11, 59)) == 0  # once a day
    assert sweep_at(client, ist_at(second, 11, 59)) == 1
    assert queued(db, "leave_overdue") == [
        (f"leave-overdue:{got['id']}:{first.isoformat()}", "anna@geu.ac.in"),
        (f"leave-overdue:{got['id']}:{second.isoformat()}", "anna@geu.ac.in"),
    ]
    office = queued(db, "leave_overdue_office")
    assert [email for _, email in office] == ["warden.a@geu.ac.in", "warden.a@geu.ac.in"]
    assert office[0][0].startswith(f"leave-overdue-office:{got['id']}:{first.isoformat()}:")


def test_overdue_reminder_words(client, db, on, warden, anna):
    """Both messages, as queued (a student and a warden without the app get the email)."""
    got = approved(client, warden, anna, start=0, nights=2)
    start(client, anna, got["id"])
    end = today() + timedelta(days=2)
    due = ist_at(end, 21, 30)
    away_due(db, due)
    sweep_at(client, ist_at(end + timedelta(days=1), 9, 30))
    payloads = dict(
        db.execute(
            text("SELECT kind, payload FROM alert_outbox WHERE kind LIKE 'leave_overdue%'")
        ).all()
    )
    student, office = payloads["leave_overdue"], payloads["leave_overdue_office"]
    when = f"{home_leave.day_text(end)}, 9:30 PM"
    assert (student["push"]["title"], student["push"]["body"], student["push"]["urgent"]) == (
        "You're overdue from home leave",
        f"You were due back {when}. Scan in at the gate or call the hostel office.",
        True,
    )
    assert (office["push"]["title"], office["push"]["body"], office["push"]["url"]) == (
        "Overdue from home leave",
        f"Anna was due back {when} and hasn't scanned in.",
        "/office/leave",
    )
    assert "Anna" not in office["email"]["body"]
    assert "Anna" in student["email"]["body"].split("\n")[0]  # "Hi Anna,"


def test_return_cancels_queued_leave_reminders(client, db, on, warden, anna):
    got = approved(client, warden, anna, start=0, nights=2)
    outing = start(client, anna, got["id"]).json()
    end = today() - timedelta(days=1)  # its outing was due back last night
    away_due(db, ist_at(end, 21, 30))
    sweep_at(client, ist_at(end, 9, 30))  # that morning
    sweep_at(client, ist_at(today(), 9, 30))  # overdue this morning
    assert queued(db, "leave_due") and queued(db, "leave_overdue")
    r = client.post(
        f"/admin/outings/{outing['id']}/correction",
        json={
            "kind": "return",
            "returned_at": (datetime.now(UTC) - timedelta(minutes=1)).isoformat(),
            "reason": "Back at the hostel office",
        },
        headers=warden,
    )
    assert r.status_code == 200, r.text
    assert cancelled(db) == ["leave_due", "leave_overdue", "leave_overdue_office"]


# ---------- data: retention, account deletion, export and the record ----------


def delete_account(client, headers):
    return client.post("/auth/delete-account", json={"password": PASSWORD}, headers=headers)


def back_from_leave(client, db, warden, headers, **kwargs) -> dict:
    """A leave taken and ended (started in the app, its return recorded by the office)."""
    got = approved(client, warden, headers, **kwargs)
    outing = start(client, headers, got["id"]).json()
    db.execute(text("UPDATE outings SET left_at = left_at - interval '1 hour'"))
    db.commit()
    r = client.post(
        f"/admin/outings/{outing['id']}/correction",
        json={
            "kind": "return",
            "returned_at": (datetime.now(UTC) - timedelta(minutes=1)).isoformat(),
            "reason": "Back at the hostel office",
        },
        headers=warden,
    )
    assert r.status_code == 200, r.text
    return got


def test_export_includes_leaves(client, db, on, warden, anna, bina):
    used = back_from_leave(client, db, warden, anna)
    waiting_one = booked(client, anna, start=3)
    booked(client, bina)  # never in Anna's export
    r = client.get("/profile/export", headers=anna)
    assert r.status_code == 200, r.text
    exported = r.json()["home_leaves"]
    assert [(x["id"], x["status"]) for x in exported] == [
        (used["id"], "approved"),
        (waiting_one["id"], "pending"),
    ]
    first = exported[0]
    assert (first["destination"], first["hostel"], first["closed_at"] is not None) == (
        "Dehradun",
        "Hostel A",
        True,
    )
    outing_id = db.execute(text("SELECT id::text FROM outings")).scalar_one()
    assert first["outing_id"] == outing_id
    assert "decided_by" not in first  # no staff ids in an export
    assert first["parent_knows_at"] and first["decided_at"]


def test_retention_purges_closed_unused_keeps_used(
    client, db, on, head, warden, anna, bina, hostels
):
    used = back_from_leave(client, db, warden, anna)
    declined = booked(client, bina)
    assert decide(client, head, declined["id"], approve=False).status_code == 200
    chitra = leaver(client, "chitra@geu.ac.in", "Chitra", hostels["A"])
    recent = booked(client, chitra)
    assert client.delete(f"/leave/{recent['id']}", headers=chitra).status_code == 204
    # The used and declined ones closed long ago; Chitra's cancelled one just now.
    db.execute(
        text("UPDATE home_leaves SET closed_at = now() - interval '181 days' WHERE id IN (:a, :b)"),
        {"a": used["id"], "b": declined["id"]},
    )
    db.commit()
    assert run_sweep(client, None).deleted_leaves == 1
    left = set(db.execute(text("SELECT id::text FROM home_leaves")).scalars())
    assert left == {used["id"], recent["id"]}  # used: kept with its outing
    db.execute(text("UPDATE campus_settings SET scan_retention_days = 30"))
    db.execute(text("UPDATE home_leaves SET closed_at = now() - interval '31 days'"))
    db.commit()
    assert run_sweep(client, None).deleted_leaves == 1
    assert list(db.execute(text("SELECT id::text FROM home_leaves")).scalars()) == [used["id"]]


def test_delete_account_drops_unused_leaves_and_refuses_while_away(
    client, db, on, warden, anna, gate
):
    used = back_from_leave(client, db, warden, anna)
    away = approved(client, warden, anna, start=0)
    scan(client, anna, gate, purpose="leave")
    r = delete_account(client, anna)
    assert r.status_code == 409, r.text  # out on leave
    age_scans(db)
    scan(client, anna, gate)
    booked(client, anna, start=3)
    db.execute(
        text(
            "UPDATE home_leaves SET created_at = now() - interval '16 minutes' "
            "WHERE status = 'pending'"
        )
    )
    db.commit()
    sweep_at(client, datetime.now(UTC))  # the wardens' reminder about it, queued, not sent
    assert queued(db, "leave_reminder")
    assert delete_account(client, anna).status_code == 204
    rows = db.execute(text("SELECT id::text, student_id FROM home_leaves ORDER BY created_at"))
    assert [tuple(r) for r in rows] == [(used["id"], None), (away["id"], None)]
    assert queued(db, "leave_reminder") == []  # given up with the leave it was about
    assert "leave_reminder" in cancelled(db)
    # The office still sees the used leaves, with the name kept on their outings.
    rows = waiting(client, warden, "past")
    assert [(x["name"], x["student_id"]) for x in rows] == [("Anna (deleted account)", None)] * 2


def turn_off(client, admin, email: str = "anna@geu.ac.in", on: bool = False):
    uid = user_id(client, admin, email)
    return client.post(f"/admin/users/{uid}/active", json={"on": on}, headers=admin)


def record_leaves(client, admin, headers, email: str = "anna@geu.ac.in") -> list[tuple]:
    """(status, who decided, the office's note) of each leave on the student's record."""
    r = client.get(f"/admin/students/{user_id(client, admin, email)}/leave", headers=headers)
    assert r.status_code == 200, r.text
    return [(x["status"], x["decided_by"], x["note"]) for x in r.json()["items"]]


def test_turning_an_account_off_closes_a_waiting_leave_and_keeps_it(
    client, db, push, on, admin, warden, head, anna
):
    got = booked(client, anna, start=3)
    leave_asked_ago(db, 16)
    sweep_at(client, datetime.now(UTC))  # the wardens' reminder about it, queued, not sent
    assert queued(db, "leave_reminder")
    assert turn_off(client, admin).status_code == 200
    assert leaves(db) == [("declined", True)]  # closed, and the row is kept
    assert record_leaves(client, admin, warden) == [
        ("declined", "Office", home_leave.ACCOUNT_OFF_NOTE)
    ]
    assert ("leave:close", "anna@geu.ac.in (Anna): account turned off") in audit(db)
    # Its queued reminder is given up, and no new one comes.
    assert queued(db, "leave_reminder") == [] and "leave_reminder" in cancelled(db)
    leave_asked_ago(db, 25 * 60)
    assert sweep_at(client, datetime.now(UTC)) == 0
    assert queued(db, "leave_backup") == []
    # Nothing left to decide, and nothing waiting on the office's lists.
    assert decide(client, warden, got["id"]).status_code == 409
    assert waiting(client, warden) == []
    # Turning it back on doesn't reopen the leave; they can book again.
    assert turn_off(client, admin, on=True).status_code == 200
    again = client.post("/auth/login", json={"email": "anna@geu.ac.in", "password": PASSWORD})
    anna = {"Authorization": f"Bearer {again.json()['access_token']}"}
    assert client.get("/leave", headers=anna).json()["open"] is None
    booked(client, anna, start=3)
    assert sorted(leaves(db)) == [("declined", True), ("pending", False)]


def test_turning_an_account_off_closes_a_booked_leave_and_keeps_its_note(
    client, db, on, admin, warden, anna
):
    got = booked(client, anna, start=0)
    r = decide(client, warden, got["id"], note="Spoke to her mother", called_parent=True)
    assert r.status_code == 200, r.text
    assert turn_off(client, admin).status_code == 200
    assert leaves(db) == [("declined", True)]
    # Closed by whoever turned the account off, not by the warden who had approved it.
    note = f"{home_leave.ACCOUNT_OFF_NOTE} Earlier note: Spoke to her mother"
    assert record_leaves(client, admin, warden) == [("declined", "Office", note)]
    assert db.execute(text("SELECT called_parent FROM home_leaves")).scalar_one() is False
    assert outings(db) == []
    # Back on: the closed leave can't be started.
    assert turn_off(client, admin, on=True).status_code == 200
    again = client.post("/auth/login", json={"email": "anna@geu.ac.in", "password": PASSWORD})
    anna = {"Authorization": f"Bearer {again.json()['access_token']}"}
    assert start(client, anna, got["id"]).status_code == 409
    assert outings(db) == []


def test_an_account_away_on_leave_cannot_be_turned_off(client, db, on, admin, warden, anna):
    got = approved(client, warden, anna, start=0)
    assert start(client, anna, got["id"]).status_code == 201
    r = turn_off(client, admin)
    assert r.status_code == 409 and "Record their return first" in r.json()["detail"]
    assert leaves(db) == [("approved", False)]
    assert db.execute(text("SELECT deactivated_at FROM users WHERE name = 'Anna'")).scalar() is None


def test_turning_an_account_off_is_refused_while_its_leave_is_being_started(
    client, db, on, admin, warden, anna
):
    """A start holds its leave's row lock until its outing is saved. Turning the account off
    in that moment is refused, not queued behind it: the student is about to be away."""
    got = approved(client, warden, anna, start=0)
    hold = text("SELECT id FROM home_leaves WHERE id = :id FOR UPDATE")
    db.execute(hold, {"id": got["id"]})  # the start, part-way
    r = turn_off(client, admin)
    db.rollback()
    assert (r.status_code, r.json()["detail"]) == (409, accounts.LEAVE_CHANGING)
    assert leaves(db) == [("approved", False)]
    assert db.execute(text("SELECT deactivated_at FROM users WHERE name = 'Anna'")).scalar() is None
    assert turn_off(client, admin).status_code == 200  # once the lock is gone
    assert leaves(db) == [("declined", True)]


def test_detached_leave_purged_with_its_outing(client, db, on, warden, anna):
    used = back_from_leave(client, db, warden, anna)
    assert delete_account(client, anna).status_code == 204
    db.execute(text("UPDATE outings SET detached_at = now() - interval '179 days'"))
    db.commit()
    result = run_sweep(client, None)
    assert (result.deleted_detached_outings, result.deleted_leaves) == (0, 0)
    assert list(db.execute(text("SELECT id::text FROM home_leaves")).scalars()) == [used["id"]]
    db.execute(text("UPDATE outings SET detached_at = now() - interval '181 days'"))
    db.commit()
    result = run_sweep(client, None)
    assert (result.deleted_detached_outings, result.deleted_leaves) == (1, 1)
    assert db.execute(text("SELECT count(*) FROM home_leaves")).scalar_one() == 0


def test_record_lists_a_students_leaves(client, db, on, admin, head, warden, anna, bina):
    first = back_from_leave(client, db, warden, anna)
    second = booked(client, anna, start=4)
    anna_id = user_id(client, admin, "anna@geu.ac.in")
    r = client.get(f"/admin/students/{anna_id}/leave", headers=warden)
    assert r.status_code == 200, r.text
    page = r.json()
    assert [(x["id"], x["status"], x["phase"]) for x in page["items"]] == [
        (second["id"], "pending", None),
        (first["id"], "approved", "back"),
    ]
    assert page["next_before"] is None
    r = client.get(f"/admin/students/{anna_id}/leave", params={"limit": 1}, headers=warden)
    assert [x["id"] for x in r.json()["items"]] == [second["id"]]
    older = client.get(
        f"/admin/students/{anna_id}/leave",
        params={"limit": 1, "before": r.json()["next_before"]},
        headers=warden,
    ).json()
    assert [x["id"] for x in older["items"]] == [first["id"]]
    # Another hostel's warden: no such student. A student: staff only.
    bina_id = user_id(client, admin, "bina@geu.ac.in")
    assert client.get(f"/admin/students/{bina_id}/leave", headers=warden).status_code == 404
    assert client.get(f"/admin/students/{anna_id}/leave", headers=bina).status_code == 403
    # Still readable after leave is switched off (the record outlives the flag).
    leave_on(db, False)
    r = client.get(f"/admin/students/{anna_id}/leave", headers=head)
    assert [x["id"] for x in r.json()["items"]] == [second["id"], first["id"]]


def test_record_top_counts_leaves_of_any_status_from_the_viewers_hostels(
    client, db, on, admin, head, warden, anna, hostels
):
    anna_id = user_id(client, admin, "anna@geu.ac.in")

    def counted(headers) -> int:
        r = client.get(f"/admin/students/{anna_id}", headers=headers)
        assert r.status_code == 200, r.text
        return r.json()["leaves"]

    assert counted(warden) == 0
    back_from_leave(client, db, warden, anna)
    cancelled_ = booked(client, anna, start=3)
    client.delete(f"/leave/{cancelled_['id']}", headers=anna)
    declined = booked(client, anna, start=3)
    decide(client, warden, declined["id"], approve=False)
    booked(client, anna, start=4)  # waiting
    assert (counted(warden), counted(head)) == (4, 4)
    # Booked from another hostel (before a move): not this warden's.
    db.execute(
        text("UPDATE home_leaves SET hostel_id = :b WHERE id = :i"),
        {"b": hostels["B"], "i": declined["id"]},
    )
    db.commit()
    assert (counted(warden), counted(head)) == (3, 4)
    leave_on(db, False)
    assert (counted(warden), counted(head)) == (3, 4)
