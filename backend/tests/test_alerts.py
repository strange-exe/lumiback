"""Wave 2 alerts: the outbox (saved with their cause, sent after, retried, never twice),
escalation follow-up (claim, call log, re-alerts, hand-over to the head wardens), request
reminders and the backup approver, calling the office, office notices, and the Help button.

Two hostels: Anna (A) and Bina (B); a warden of each, a head warden and an admin. The warden
of A never sees or touches anything of B's, and the other way round.
"""

import asyncio
import json
import time
import uuid

import httpx
import pytest
from sqlalchemy import text

from app.email import Email, MemoryMailer
from app.jobs.expiry import sweep
from app.models import OutboxMode
from app.push import MemoryPushSender, PushMessage, SendResult
from app.security.rate_limit import Limit
from app.services import accounts, escalations, outbox
from tests.helpers import PASSWORD, befriend, make_admin, set_rules, share_with, signup
from tests.test_email import _resend_mailer
from tests.test_push import register_token
from tests.test_view_as import make_developer

WARDEN_A = "ExponentPushToken[wardenAphone01]"
WARDEN_B = "ExponentPushToken[wardenBphone01]"
HEAD = "ExponentPushToken[headWardenPh01]"
ADMIN = "ExponentPushToken[adminPhone0001]"
ANNA = "ExponentPushToken[annaPhone00001]"
BINA = "ExponentPushToken[binaPhone00001]"
FRIEND = "ExponentPushToken[friendPhone001]"
FORM = {
    "purpose": "Shopping at Pacific Mall",
    "phone": "98765 43210",
    "emergency_name": "Sunita Sharma",
    "emergency_relation": "Mother",
    "emergency_phone": "+91-91234-56789",
}
FIX = {"lat": 30.31234, "lng": 78.03456, "accuracy_m": 12}


class Push(MemoryPushSender):
    """Records sends; `down` makes every send fail as a dead push service would."""

    down: bool = False

    async def send(self, tokens, message):
        if self.down:
            self.outbox.append((tokens, message))
            return SendResult(failed=set(tokens))
        return await super().send(tokens, message)


class Mailer(MemoryMailer):
    """Records emails; fails the first `failures` sends."""

    def __init__(self) -> None:
        super().__init__()
        self.failures = 0

    async def send(self, email: Email) -> None:
        if self.failures:
            self.failures -= 1
            raise RuntimeError("smtp down")
        await super().send(email)


@pytest.fixture(autouse=True)
def many_sign_ups(monkeypatch):
    """These tests sign up more people than one IP may in an hour (5)."""
    monkeypatch.setattr("app.api.auth.REGISTER_PER_IP", Limit(max_hits=100, window_seconds=3600))


@pytest.fixture
def push(client) -> Push:
    sender = Push()
    client.app.state.push = sender
    return sender


@pytest.fixture
def mailer(client) -> Mailer:
    m = Mailer()
    client.app.state.mailer = m
    return m


def token(client, headers, value):
    r = client.post(
        "/devices/push-token", json={"token": value, "platform": "android"}, headers=headers
    )
    assert r.status_code == 204, r.text


def user_id(client, admin, email):
    return client.get("/admin/users", params={"q": email}, headers=admin).json()[0]["id"]


def staff(client, admin, email, name, role, hostel_ids=()):
    headers = signup(client, email, name)[1]
    r = client.post(
        f"/admin/users/{user_id(client, admin, email)}/role",
        json={"role": role, "hostel_ids": list(hostel_ids)},
        headers=admin,
    )
    assert r.status_code == 200, r.text
    return headers


@pytest.fixture
def admin(client, db):
    headers = signup(client, "office@geu.ac.in", "Office")[1]
    make_admin(db, "office@geu.ac.in")
    return headers


@pytest.fixture
def hostels(client, admin) -> dict[str, str]:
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
def office(client, admin, hostels):
    """{"A": warden of A, "B": warden of B, "head": head warden}, each with a phone."""
    out = {
        "A": staff(client, admin, "warden.a@geu.ac.in", "Warden A", "warden", [hostels["A"]]),
        "B": staff(client, admin, "warden.b@geu.ac.in", "Warden B", "warden", [hostels["B"]]),
        "head": staff(client, admin, "head@geu.ac.in", "Head Warden", "head_warden"),
    }
    for who, phone in (("A", WARDEN_A), ("B", WARDEN_B), ("head", HEAD)):
        token(client, out[who], phone)
    token(client, admin, ADMIN)
    return out


def student(client, email, name, hostel_id, phone=None):
    headers = signup(client, email, name)[1]
    r = client.patch("/profile", json={"hostel_id": hostel_id}, headers=headers)
    assert r.status_code == 200, r.text
    if phone:
        token(client, headers, phone)
    return headers


@pytest.fixture
def anna(client, hostels):
    return student(client, "anna@geu.ac.in", "Anna", hostels["A"], ANNA)


@pytest.fixture
def bina(client, hostels):
    return student(client, "bina@geu.ac.in", "Bina", hostels["B"], BINA)


def run_sweep(client, sender=None):
    state = client.app.state
    return client.portal.call(
        sweep,
        state.sessionmaker,
        state.hub,
        sender if sender is not None else state.push,
        state.mailer,
        "https://lumiback.test",
    )


def go_out(client, headers):
    r = client.post("/outings", json={"destination": "Rajpur Road"}, headers=headers)
    assert r.status_code == 201, r.text


def sent_to(push, value) -> list[PushMessage]:
    return [m for tokens, m in push.outbox if value in tokens]


def mail_to(mailer, address) -> list[Email]:
    """Alerts emailed to `address` (outbox emails carry a key; sign-up codes don't)."""
    return [m for m in mailer.outbox if m.to == address and m.idempotency_key]


def escalate(client, db, push, headers) -> str:
    """The student goes out, is 41 min late with no answer: an escalation opens."""
    go_out(client, headers)
    db.execute(
        text(
            "UPDATE outings SET left_at = now() - interval '3 hours', "
            "expected_return_at = now() - interval '41 minutes', "
            "overdue_notified_at = now() - interval '11 minutes' WHERE returned_at IS NULL"
        )
    )
    db.commit()
    assert run_sweep(client).escalated == 1
    push.outbox.clear()
    return db.execute(text("SELECT id FROM escalations ORDER BY created_at DESC")).scalar_one()


def opened_ago(db, minutes, realerted=None):
    db.execute(
        text(
            "UPDATE escalations SET created_at = now() - make_interval(mins => :m), "
            "realerted_at = CASE WHEN CAST(:r AS integer) IS NULL THEN realerted_at "
            "ELSE now() - make_interval(mins => CAST(:r AS integer)) END"
        ),
        {"m": minutes, "r": realerted},
    )
    db.commit()


def rows(db):
    return db.execute(
        text("SELECT key, kind, mode, sent_at, failed_at, payload, attempts FROM alert_outbox")
    ).all()


def audit(db, action):
    return db.execute(
        text("SELECT target FROM admin_audit WHERE action = :a ORDER BY id"), {"a": action}
    ).all()


# ---------- the outbox ----------


LATE_31 = (
    "UPDATE outings SET left_at = now() - interval '3 hours', "
    "expected_return_at = now() - interval '31 minutes'"
)


def test_a_late_alert_is_saved_with_the_outing_and_sent_after(client, db, push, anna):
    go_out(client, anna)
    db.execute(text(LATE_31))
    db.commit()
    # No sender (e.g. the process died right after the commit): the alert waits in the outbox.
    state = client.app.state
    result = client.portal.call(sweep, state.sessionmaker, state.hub, None, None, "")
    assert result.overdue_notified == 1
    [row] = rows(db)
    assert (row.kind, row.mode, row.sent_at) == ("late_alert", "push_or_email", None)
    assert row.payload["push"]["urgent"] is True
    # The next sweep sends it, once, and forgets the message.
    assert run_sweep(client).alerts.sent == 1
    [m] = sent_to(push, ANNA)
    assert m.title == "Return overdue: 31 min"
    assert m.body == (
        "Are you OK? Tap to confirm. No response in 10 min escalates to the hostel office."
    )
    # A late alert sent twice (a retry that did reach the phone) shows once; after an hour it
    # is no longer worth delivering (the office has followed up by then).
    assert (m.tag, m.ttl) == (f"late:{row.key.split(':')[1]}", 3600)
    [row] = rows(db)
    assert row.sent_at is not None and row.payload == {}
    assert run_sweep(client).alerts.sent == 0
    assert len(sent_to(push, ANNA)) == 1


def test_a_saved_push_field_this_version_lacks_is_dropped_not_fatal(client, db, push, anna):
    """A row a newer version queued (then rolled back) may name a push field this one doesn't
    know: the alert is still sent, without it."""
    go_out(client, anna)
    db.execute(text(LATE_31))
    db.commit()
    state = client.app.state
    client.portal.call(sweep, state.sessionmaker, state.hub, None, None, "")  # queued only
    db.execute(
        text(
            "UPDATE alert_outbox "
            "SET payload = jsonb_set(payload, '{push,badge}', CAST('3' AS jsonb))"
        )
    )
    db.commit()
    assert run_sweep(client).alerts.sent == 1
    [m] = sent_to(push, ANNA)
    assert m.title == "Return overdue: 31 min" and m.urgent


def test_a_failed_push_is_retried_with_backoff_not_lost(client, db, push, office, anna):
    push.down = True
    escalate(client, db, push, anna)
    pushes = [r for r in rows(db) if r.mode == "push"]
    assert pushes and all(r.sent_at is None for r in pushes)
    # The first push failed, so the pass stopped trying push: the rest wait, untried.
    assert sorted(r.attempts for r in pushes) == [0] * (len(pushes) - 1) + [1]
    waits = db.execute(
        text(
            "SELECT last_error, next_attempt_at - now() > interval '20 seconds' "
            "FROM alert_outbox WHERE mode = 'push' AND attempts = 1"
        )
    ).all()
    assert all(error == "push failed" and later for error, later in waits)
    assert run_sweep(client).alerts.sent == 0  # still down: nothing went
    # A down sender still records each failed try, and which row a pass tries first among
    # equals isn't fixed: forget the failed tries so only real sends are counted.
    push.outbox.clear()
    push.down = False
    db.execute(text("UPDATE alert_outbox SET next_attempt_at = now()"))
    db.commit()
    run_sweep(client)
    assert len(sent_to(push, HEAD)) == 1 and sent_to(push, HEAD)[0].urgent
    assert all(r.sent_at is not None for r in rows(db))


def test_a_failed_email_is_retried_with_the_same_idempotency_key(
    client, db, push, mailer, office, anna
):
    mailer.failures = 100
    escalate(client, db, push, anna)
    emails = [r for r in rows(db) if r.mode == "email"]
    assert emails and all(r.sent_at is None for r in emails)
    mailer.failures = 0
    db.execute(text("UPDATE alert_outbox SET next_attempt_at = now()"))
    db.commit()
    run_sweep(client)
    keys = {r.key for r in rows(db) if r.mode == "email"}
    alerts = [m for m in mailer.outbox if m.idempotency_key]  # not the sign-up codes
    assert {m.idempotency_key for m in alerts} == keys
    assert len(alerts) == len(keys)  # one each


def test_after_the_last_try_it_is_given_up_and_emptied(client, db, push, office, anna):
    push.down = True
    escalate(client, db, push, anna)
    db.execute(
        text("UPDATE alert_outbox SET attempts = :n WHERE mode = 'push'"),
        {"n": outbox.MAX_ATTEMPTS - 1},
    )
    pushes = [r for r in rows(db) if r.mode == "push"]
    for _ in pushes:  # one push try a pass while push is down
        db.execute(text("UPDATE alert_outbox SET next_attempt_at = now() WHERE failed_at IS NULL"))
        db.commit()
        run_sweep(client)
    for r in (r for r in rows(db) if r.mode == "push"):
        assert r.failed_at is not None and r.payload == {} and r.sent_at is None


def test_the_same_alert_twice_is_one_row(client, db):
    async def twice():
        async with client.app.state.sessionmaker() as session:
            ids = [
                await outbox.enqueue(
                    session,
                    key="test:once",
                    kind="test",
                    mode=OutboxMode.EMAIL,
                    email=Email("a@example.com", "Subject", "Body"),
                )
                for _ in range(2)
            ]
            await session.commit()
            return ids

    first, second = client.portal.call(twice)
    assert first is not None and second is None
    assert len(rows(db)) == 1


def test_a_claimed_alert_is_not_sent_by_a_second_sender(client, db, push, mailer, office, anna):
    """Two senders at once (the sweep and a background task): the lease keeps one out."""
    push.down = True
    escalate(client, db, push, anna)
    db.execute(text("UPDATE alert_outbox SET next_attempt_at = now(), sent_at = NULL"))
    db.commit()
    state = client.app.state
    claimed = client.portal.call(outbox._claim, state.sessionmaker, None)
    assert claimed is not None
    sent = client.portal.call(outbox.deliver, state.sessionmaker, push, mailer, [claimed.id])
    assert sent == outbox.Delivery()  # leased: nobody else may send it


def test_an_alert_cancelled_while_sending_stays_cancelled(client, db):
    """Account deletion cancels a queued alert while a sender holds it: the sender finishing
    afterwards must not stamp it sent too (a row is sent or failed, never both)."""
    state = client.app.state

    async def enqueue_one() -> None:
        async with state.sessionmaker() as session:
            await outbox.enqueue(
                session,
                key="test:cancel-race",
                kind="test",
                mode=OutboxMode.EMAIL,
                email=Email("a@example.com", "Subject", "Body"),
            )
            await session.commit()

    async def cancel_it() -> None:
        async with state.sessionmaker() as session:
            assert await outbox.cancel(session, ["test:cancel-race"]) == 1
            await session.commit()

    client.portal.call(enqueue_one)
    claimed = client.portal.call(outbox._claim, state.sessionmaker, None)
    assert claimed is not None
    client.portal.call(cancel_it)
    client.portal.call(outbox._finish, state.sessionmaker, claimed, None)
    [row] = rows(db)
    assert row.failed_at is not None and row.sent_at is None


def test_sent_alerts_are_deleted_after_a_week(client, db, push, anna):
    go_out(client, anna)
    db.execute(text(LATE_31))
    db.commit()
    run_sweep(client)
    db.execute(text("UPDATE alert_outbox SET sent_at = now() - interval '8 days'"))
    db.commit()
    assert run_sweep(client).deleted_alerts == 1
    assert rows(db) == []


def test_resend_gets_the_idempotency_key():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["key"] = request.headers.get("idempotency-key")
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={"id": "abc"})

    email = Email("riya@geu.ac.in", "Subject", "Body", idempotency_key="late:123")
    asyncio.run(_resend_mailer(handler).send(email))
    assert seen["key"] == "late:123"
    assert "idempotency_key" not in seen["body"]


# ---------- escalation follow-up ----------


def test_unclaimed_it_is_re_alerted_to_its_hostel_then_handed_over(
    client, db, push, office, anna, bina
):
    eid = escalate(client, db, push, anna)
    assert run_sweep(client).followed_up == 0  # just opened
    opened_ago(db, 16)
    assert run_sweep(client).followed_up == 1
    [m] = sent_to(push, WARDEN_A)
    assert m.urgent and m.title == "Escalation still unclaimed"
    assert m.body == "No one has claimed it. Open Escalations and choose I'm on it."
    # A follow-up replaces this escalation's last push, never another student's; a phone that
    # was off for hours still gets it (a day to arrive).
    assert (m.tag, m.ttl) == (f"escalation:{eid}", 24 * 3600)
    assert sent_to(push, HEAD) == [] and sent_to(push, WARDEN_B) == []
    assert run_sweep(client).followed_up == 0  # the next one is 15 min after this
    opened_ago(db, 25, realerted=16)
    assert run_sweep(client).followed_up == 1
    assert len(sent_to(push, WARDEN_A)) == 2
    # 30 min unclaimed: the head wardens take over (the admin isn't one).
    push.outbox.clear()
    opened_ago(db, 31, realerted=6)
    assert run_sweep(client).followed_up == 1
    [m] = sent_to(push, HEAD)
    assert m.title == "Escalation unclaimed: 30 min"
    assert m.body == "Open Escalations and choose I'm on it to take over."
    assert (m.tag, m.ttl) == (f"escalation:{eid}", 24 * 3600)
    assert sent_to(push, WARDEN_A) == [] and sent_to(push, ADMIN) == []
    assert db.execute(text("SELECT handed_over_at IS NOT NULL FROM escalations")).scalar_one()
    # After the hand-over, re-alerts go to the head wardens.
    opened_ago(db, 47, realerted=16)
    run_sweep(client)
    assert len(sent_to(push, HEAD)) == 2 and sent_to(push, WARDEN_A) == []
    [e] = client.get("/admin/escalations", headers=office["head"]).json()
    assert e["realerts"] == 3 and e["handed_over_at"] is not None


OPENED = "Escalation: no response in 10 min"


def late_41(db, email: str | None = None) -> None:
    """Open outings (or `email`'s only) 41 min late with no answer: the next sweep escalates."""
    db.execute(
        text(
            "UPDATE outings SET left_at = now() - interval '3 hours', "
            "expected_return_at = now() - interval '41 minutes', "
            "overdue_notified_at = now() - interval '11 minutes' WHERE returned_at IS NULL "
            "AND (CAST(:email AS text) IS NULL "
            "OR student_id = (SELECT id FROM users WHERE email = :email))"
        ),
        {"email": email},
    )
    db.commit()


def escalation_ids(db) -> list[str]:
    found = db.execute(text("SELECT id FROM escalations ORDER BY created_at")).scalars()
    return [str(i) for i in found]


def test_two_escalations_never_replace_each_other_on_a_phone(client, db, push, office, anna, bina):
    """Each escalation's pushes carry its own tag (ids only, no name): a second student's
    escalation must not replace the first one on a staff phone."""
    go_out(client, anna)
    late_41(db)
    assert run_sweep(client).escalated == 1
    go_out(client, bina)
    late_41(db, "bina@geu.ac.in")
    assert run_sweep(client).escalated == 1
    first, second = escalation_ids(db)
    opened = [m for m in sent_to(push, HEAD) if m.title == OPENED]
    assert [m.tag for m in opened] == [f"escalation:{first}", f"escalation:{second}"]
    assert all(m.ttl == 24 * 3600 for m in opened)
    # Their re-alerts keep their own tags too.
    push.outbox.clear()
    opened_ago(db, 16)
    assert run_sweep(client).followed_up == 2
    [a] = sent_to(push, WARDEN_A)
    [b] = sent_to(push, WARDEN_B)
    assert (a.tag, b.tag) == (f"escalation:{first}", f"escalation:{second}")


def test_one_sweep_opening_two_escalations_tags_its_batch(client, db, push, office, anna, bina):
    """One push tells of both: its tag is the batch's, not either escalation's."""
    go_out(client, anna)
    go_out(client, bina)
    late_41(db)
    assert run_sweep(client).escalated == 2
    ids = escalation_ids(db)
    [m] = [m for m in sent_to(push, HEAD) if m.title == OPENED]
    assert m.tag == f"escalations:{min(ids)}"
    assert m.tag not in {f"escalation:{i}" for i in ids}
    assert "Anna" not in m.tag and "Bina" not in m.tag


def test_a_claim_stops_the_re_alerts(client, db, push, office, anna):
    e_id = escalate(client, db, push, anna)
    r = client.post(f"/admin/escalations/{e_id}/claim", headers=office["A"])
    assert r.status_code == 204, r.text
    [e] = client.get("/admin/escalations", headers=office["A"]).json()
    assert (e["claimed_by"], e["claimed_by_me"]) == ("Warden A", True)
    [e] = client.get("/admin/escalations", headers=office["head"]).json()
    assert e["claimed_by_me"] is False
    opened_ago(db, 45)
    assert run_sweep(client).followed_up == 0
    assert push.outbox == []
    # Named as other student actions are (email, then who), so searching for Anna finds it.
    assert audit(db, "escalation:claim") == [("anna@geu.ac.in (Anna)",)]
    # Claiming again is a no-op; someone else's claim stays theirs.
    assert client.post(f"/admin/escalations/{e_id}/claim", headers=office["A"]).status_code == 204
    assert len(audit(db, "escalation:claim")) == 1
    r = client.post(f"/admin/escalations/{e_id}/claim", headers=office["head"])
    assert (r.status_code, r.json()["detail"]) == (409, "Warden A is already on it")


def test_a_released_claim_starts_the_re_alerts_again(
    client, db, push, admin, hostels, office, anna
):
    e_id = escalate(client, db, push, anna)
    other = staff(client, admin, "warden.a2@geu.ac.in", "Warden A2", "warden", [hostels["A"]])
    client.post(f"/admin/escalations/{e_id}/claim", headers=office["A"])
    # Another warden of the hostel can't take it back; a head warden can.
    r = client.delete(f"/admin/escalations/{e_id}/claim", headers=other)
    assert r.status_code == 409
    r = client.delete(f"/admin/escalations/{e_id}/claim", headers=office["head"])
    assert r.status_code == 204
    assert audit(db, "escalation:release") == [("anna@geu.ac.in (Anna)",)]
    [e] = client.get("/admin/escalations", headers=office["A"]).json()
    assert e["claimed_by"] is None


def test_another_hostels_warden_cannot_claim_release_or_log(client, db, push, office, anna):
    e_id = escalate(client, db, push, anna)
    b = office["B"]
    assert client.post(f"/admin/escalations/{e_id}/claim", headers=b).status_code == 404
    assert client.delete(f"/admin/escalations/{e_id}/claim", headers=b).status_code == 404
    r = client.post(f"/admin/escalations/{e_id}/calls", json={"outcome": "no_answer"}, headers=b)
    assert r.status_code == 404
    assert db.execute(text("SELECT claimed_by FROM escalations")).scalar_one() is None
    assert db.execute(text("SELECT count(*) FROM escalation_calls")).scalar_one() == 0


def test_students_cannot_follow_up(client, db, push, office, anna):
    e_id = escalate(client, db, push, anna)
    assert client.post(f"/admin/escalations/{e_id}/claim", headers=anna).status_code == 403


def test_a_logged_call_is_listed_and_claims_it(client, db, push, office, anna):
    e_id = escalate(client, db, push, anna)
    db.execute(text("UPDATE users SET roll_no = '2510370' WHERE email = 'anna@geu.ac.in'"))
    db.commit()
    r = client.post(
        f"/admin/escalations/{e_id}/calls",
        json={"outcome": "reached_contact", "note": "  Mother says she is on the way  "},
        headers=office["A"],
    )
    assert r.status_code == 201, r.text
    assert (r.json()["by"], r.json()["note"]) == ("Warden A", "Mother says she is on the way")
    client.post(
        f"/admin/escalations/{e_id}/calls", json={"outcome": "no_answer"}, headers=office["head"]
    )
    [e] = client.get("/admin/escalations", headers=office["A"]).json()
    assert e["claimed_by"] == "Warden A"
    assert [(c["by"], c["outcome"]) for c in e["calls"]] == [
        ("Warden A", "reached_contact"),
        ("Head Warden", "no_answer"),
    ]
    bad = client.post(
        f"/admin/escalations/{e_id}/calls",
        json={"outcome": "no_answer", "note": "line\nbreak"},
        headers=office["A"],
    )
    assert bad.status_code == 422
    client.post(f"/admin/escalations/{e_id}/resolve", json={}, headers=office["A"])
    r = client.post(
        f"/admin/escalations/{e_id}/calls", json={"outcome": "no_answer"}, headers=office["A"]
    )
    assert (r.status_code, r.json()["detail"]) == (409, "This was already handled")
    assert client.post(f"/admin/escalations/{e_id}/claim", headers=office["A"]).status_code == 409
    anna_is = "anna@geu.ac.in (Anna, 2510370)"
    assert audit(db, "escalation:call") == [
        (f"reached_contact: {anna_is}",),
        (f"no_answer: {anna_is}",),
    ]
    assert audit(db, "escalation:resolve") == [(anna_is,)]


def test_a_logged_call_keeps_its_outcome_in_the_log_with_a_long_name(
    client, db, push, office, anna
):
    """The log's target is cut at 160 characters: the outcome (the entry's only new fact)
    comes first, and a long name is shortened, so the email and roll number stay too."""
    e_id = escalate(client, db, push, anna)
    email = "a" * 26 + "@geu.ac.in"  # 17 + 36 + 2 + 100 + 10 = 165: the name must give way
    db.execute(
        text(
            "UPDATE users SET name = :n, roll_no = '2510370', email = :e"
            " WHERE email = 'anna@geu.ac.in'"
        ),
        {"n": "N" * 100, "e": email},
    )
    db.commit()
    r = client.post(
        f"/admin/escalations/{e_id}/calls",
        json={"outcome": "reached_contact"},
        headers=office["A"],
    )
    assert r.status_code == 201, r.text
    [(target,)] = audit(db, "escalation:call")
    assert target.startswith(f"reached_contact: {email} (NNN")
    assert target.endswith(", 2510370)")
    assert len(target) <= 160


def test_follow_up_is_read_only_while_viewing_as(client, db, push, office, anna):
    e_id = escalate(client, db, push, anna)
    dev = signup(client, "dev@example.com", "Dev")[1]
    make_developer(db, "dev@example.com")
    viewing = {**dev, "X-View-As-Role": "warden"}
    for method, path, body in (
        ("post", f"/admin/escalations/{e_id}/claim", None),
        ("post", f"/admin/escalations/{e_id}/calls", {"outcome": "no_answer"}),
        ("post", "/admin/notices", {"message": "Come back"}),
    ):
        r = client.request(method.upper(), path, json=body, headers=viewing)
        assert (r.status_code, r.json()["detail"]) == (
            403,
            "Read-only while viewing as another role",
        )
    assert db.execute(text("SELECT claimed_by FROM escalations")).scalar_one() is None


# ---------- the timings ----------


def test_admins_set_the_timings(client, db, admin, office):
    got = client.get("/admin/settings", headers=admin).json()
    assert [got[k] for k in ("request_remind_minutes", "request_backup_minutes")] == [15, 30]
    assert [got[k] for k in ("escalation_realert_minutes", "escalation_takeover_minutes")] == [
        15,
        30,
    ]
    body = {"scan_retention_days": 180, "escalation_realert_minutes": 5}
    r = client.put("/admin/settings", json=body, headers=admin)
    assert r.status_code == 200 and r.json()["escalation_realert_minutes"] == 5
    assert "re-alert 5 min" in audit(db, "settings")[-1].target
    # Left out: kept.
    r = client.put("/admin/settings", json={"scan_retention_days": 180}, headers=admin)
    assert r.json()["escalation_realert_minutes"] == 5
    assert r.json()["request_remind_minutes"] == 15
    for bad in (4, 241):
        body = {"scan_retention_days": 180, "request_remind_minutes": bad}
        assert client.put("/admin/settings", json=body, headers=admin).status_code == 422
    body = {"scan_retention_days": 180, "request_remind_minutes": 20}
    for who in (office["A"], office["head"]):
        assert client.put("/admin/settings", json=body, headers=who).status_code == 403


def test_the_sweep_uses_the_admins_timings(client, db, push, admin, office, anna):
    client.put(
        "/admin/settings",
        json={"scan_retention_days": 180, "escalation_realert_minutes": 5},
        headers=admin,
    )
    escalate(client, db, push, anna)
    opened_ago(db, 6)
    assert run_sweep(client).followed_up == 1


# ---------- request reminders and the backup approver ----------


def send_request(client, db, headers):
    set_rules(db, "open", needs_form=True)
    r = client.post("/outings/request", json=FORM, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()["id"]


def asked_ago(db, minutes):
    db.execute(
        text("UPDATE outing_requests SET created_at = now() - make_interval(mins => :m)"),
        {"m": minutes},
    )
    db.commit()


def test_a_waiting_request_reminds_its_wardens_then_the_head_warden(client, db, push, office, anna):
    send_request(client, db, anna)
    push.outbox.clear()
    asked_ago(db, 10)
    assert run_sweep(client).reminded_requests == 0
    asked_ago(db, 16)
    assert run_sweep(client).reminded_requests == 1
    [m] = sent_to(push, WARDEN_A)
    assert m.title == "Pending request: 16 min" and not m.urgent
    assert m.body == "Anna is waiting for a decision."
    # The reminder replaces the "new request" notice for the same request.
    assert m.tag.startswith("request:") and m.ttl == 24 * 3600
    assert sent_to(push, HEAD) == [] and sent_to(push, WARDEN_B) == []
    assert run_sweep(client).reminded_requests == 0  # once
    asked_ago(db, 31)
    assert run_sweep(client).reminded_requests == 1
    [m] = sent_to(push, HEAD)
    assert m.title == "Backup decision required"
    assert m.body == "Anna has waited 31 min. Approve or decline in Requests."
    assert len(sent_to(push, WARDEN_A)) == 1
    assert run_sweep(client).reminded_requests == 0
    # The head warden may decide it.
    req = client.get("/admin/requests", headers=office["head"]).json()[0]
    r = client.post(
        f"/admin/requests/{req['id']}/decision", json={"approve": True}, headers=office["head"]
    )
    assert r.status_code == 200, r.text


def test_a_decided_request_is_not_reminded(client, db, push, office, anna):
    request_id = send_request(client, db, anna)
    client.post(
        f"/admin/requests/{request_id}/decision", json={"approve": False}, headers=office["A"]
    )
    asked_ago(db, 31)
    assert run_sweep(client).reminded_requests == 0


def test_a_warden_without_the_app_is_emailed_without_the_name(
    client, db, push, mailer, admin, hostels, anna
):
    staff(client, admin, "warden.a@geu.ac.in", "Warden A", "warden", [hostels["A"]])
    send_request(client, db, anna)
    asked_ago(db, 16)
    run_sweep(client)
    [mail] = mail_to(mailer, "warden.a@geu.ac.in")
    assert "waited 16 minutes" in mail.subject and "Anna" not in mail.body
    assert "https://lumiback.test/admin/requests" in mail.body


# ---------- calling the office ----------


@pytest.fixture
def numbered(client, office, hostels):
    r = client.patch(
        f"/admin/hostels/{hostels['A']}/contact",
        json={"warden_name": "Mr Rawat", "warden_phone": "98765 11111"},
        headers=office["A"],
    )
    assert r.status_code == 200, r.text


def test_a_student_who_is_out_sees_the_office_number(client, numbered, anna, bina):
    go_out(client, anna)
    office = client.get("/outings/current", headers=anna).json()["office"]
    assert (office["hostel"], office["name"]) == ("Hostel A", "Mr Rawat")
    assert office["phone"].endswith("9876511111")
    go_out(client, bina)
    office = client.get("/outings/current", headers=bina).json()["office"]
    assert (office["hostel"], office["phone"]) == ("Hostel B", None)  # no number: call me


def test_ask_the_office_to_call_tells_the_hostels_wardens(client, db, push, mailer, office, anna):
    r = client.post("/outings/current/call-me", headers=anna)
    assert r.status_code == 404  # not out
    go_out(client, anna)
    r = client.post("/outings/current/call-me", headers=anna)
    assert (r.status_code, r.json()["notified"]) == (202, 1)
    [m] = sent_to(push, WARDEN_A)
    anna_id = client.get("/auth/me", headers=anna).json()["id"]
    assert m.urgent and "Anna" in m.title and m.url == f"/office/student/{anna_id}"
    # A warden's phone that was off for a few hours still gets it (there is no email then).
    assert (m.tag, m.ttl) == (f"call-me:{anna_id}", 24 * 3600)
    assert sent_to(push, WARDEN_B) == [] and sent_to(push, HEAD) == []
    for _ in range(2):
        assert client.post("/outings/current/call-me", headers=anna).status_code == 202
    assert client.post("/outings/current/call-me", headers=anna).status_code == 429


# ---------- office notices ----------


def test_a_warden_sends_a_notice_to_their_hostels_students_who_are_out(
    client, db, push, mailer, office, hostels, anna, bina
):
    go_out(client, anna)
    go_out(client, bina)
    r = client.post(
        "/admin/notices", json={"message": "The gate closes at 9 tonight"}, headers=office["A"]
    )
    assert (r.status_code, r.json()) == (200, {"sent": 1})
    [m] = sent_to(push, ANNA)
    assert (m.title, m.body, m.urgent) == (
        "Hostel office notice",
        "The gate closes at 9 tonight",
        False,
    )
    assert m.tag.startswith("notice:") and m.ttl == 24 * 3600
    assert sent_to(push, BINA) == []
    [(target,)] = audit(db, "notice:send")
    assert target == "1 out, all their hostels"  # who and where; the text went to the students
    # Another hostel is a 404; students can't send.
    body = {"message": "Come back", "hostel_id": hostels["B"]}
    assert client.post("/admin/notices", json=body, headers=office["A"]).status_code == 404
    assert client.post("/admin/notices", json=body, headers=anna).status_code == 403
    for bad in ("", " ", "a" + chr(0) + "b", "x" * 201):
        r = client.post("/admin/notices", json={"message": bad}, headers=office["A"])
        assert r.status_code == 422


def test_a_retried_notice_with_the_same_key_goes_out_once(client, db, push, office, hostels, anna):
    go_out(client, anna)
    headers = {**office["A"], "Idempotency-Key": str(uuid.uuid4())}
    body = {"message": "The gate closes at 9 tonight"}
    first = client.post("/admin/notices", json=body, headers=headers)
    again = client.post("/admin/notices", json=body, headers=headers)
    assert (
        (first.status_code, first.json())
        == (again.status_code, again.json())
        == (
            200,
            {"sent": 1},
        )
    )
    assert len(sent_to(push, ANNA)) == 1
    assert len(audit(db, "notice:send")) == 1
    bad = client.post(
        "/admin/notices", json=body, headers={**office["A"], "Idempotency-Key": "again"}
    )
    assert bad.status_code == 422
    assert len(sent_to(push, ANNA)) == 1


def test_the_same_key_with_a_changed_notice_is_refused_not_replayed(
    client, db, push, office, hostels, anna
):
    """The first answer was lost, then the warden turned on Recall: replaying "Sent to 1"
    would hide that no recall went out. Like Stripe, a reused key with other content is a 422."""
    go_out(client, anna)
    headers = {**office["A"], "Idempotency-Key": str(uuid.uuid4())}
    first = client.post("/admin/notices", json={"message": "Gate at 9"}, headers=headers)
    assert first.status_code == 200
    for changed in ({"message": "Gate at 9", "recall": True}, {"message": "Gate at 8"}):
        r = client.post("/admin/notices", json=changed, headers=headers)
        assert r.status_code == 422, r.text
        assert "Idempotency-Key" in r.json()["detail"]
    assert len(sent_to(push, ANNA)) == 1
    assert len(audit(db, "notice:send")) == 1
    # The same content still gets the first answer back.
    again = client.post("/admin/notices", json={"message": "Gate at 9"}, headers=headers)
    assert (again.status_code, again.json()) == (200, first.json())


def test_a_head_warden_recalls_every_student_who_is_out(
    client, db, push, office, hostels, anna, bina
):
    go_out(client, anna)
    go_out(client, bina)
    r = client.post(
        "/admin/notices",
        json={"message": "Come back now, the road is closed", "recall": True},
        headers=office["head"],
    )
    assert r.json() == {"sent": 2}
    for phone in (ANNA, BINA):
        [m] = sent_to(push, phone)
        assert m.urgent and m.title == "Recall: return to the hostel now"
        assert m.ttl == 24 * 3600  # a phone off for an hour still gets the recall
    assert len(audit(db, "notice:recall")) == 1
    # One hostel only.
    r = client.post(
        "/admin/notices",
        json={"message": "Hostel B only", "hostel_id": hostels["B"]},
        headers=office["head"],
    )
    assert r.json() == {"sent": 1} and len(sent_to(push, BINA)) == 2


def test_a_student_without_the_app_is_emailed_the_notice(client, db, push, mailer, office, hostels):
    carl = student(client, "carl@geu.ac.in", "Carl", hostels["A"])
    go_out(client, carl)
    client.post("/admin/notices", json={"message": "Bring your ID card"}, headers=office["A"])
    [mail] = mail_to(mailer, "carl@geu.ac.in")
    assert "Bring your ID card" in mail.body


def test_a_recall_comes_on_safety_alerts_and_a_plain_notice_on_return_reminders(
    client, db, push, office, anna
):
    """On a phone with the "Safety alerts" channel: a recall is a safety message, a plain
    notice isn't (the student's Return reminders switch decides about it)."""
    register_token(client, anna, ANNA, safety=True)
    go_out(client, anna)
    client.post("/admin/notices", json={"message": "Gate closes at 9"}, headers=office["A"])
    [m] = sent_to(push, ANNA)
    assert (m.channel, m.urgent) == ("return-reminders", False)
    push.outbox.clear()
    body = {"message": "Come back now", "recall": True}
    client.post("/admin/notices", json=body, headers=office["A"])
    [m] = sent_to(push, ANNA)
    assert (m.channel, m.urgent) == ("safety-alerts", True)


def test_a_plain_notice_is_muted_with_return_reminders_but_a_recall_is_not(
    client, db, push, mailer, office, anna
):
    register_token(client, anna, ANNA, muted=["return-reminders"], safety=True)
    go_out(client, anna)
    client.post("/admin/notices", json={"message": "Gate closes at 9"}, headers=office["A"])
    assert sent_to(push, ANNA) == [] and mail_to(mailer, "anna@geu.ac.in") == []
    body = {"message": "Come back now", "recall": True}
    client.post("/admin/notices", json=body, headers=office["A"])
    [m] = sent_to(push, ANNA)
    assert m.channel == "safety-alerts"


# ---------- the help button ----------


@pytest.fixture
def friend(client, anna):
    _, headers = signup(client, "friend@geu.ac.in", "Friend")
    token(client, headers, FRIEND)
    befriend(client, anna, "friend@geu.ac.in", headers)
    share_with(client, anna, [client.get("/auth/me", headers=headers).json()["id"]])
    # The share contact invite and its acceptance are pushed too: not what these tests watch.
    if isinstance(client.app.state.push, MemoryPushSender):
        client.app.state.push.outbox.clear()
    return headers


def test_help_reaches_the_office_followers_and_the_emergency_contact(
    client, db, push, mailer, numbered, office, anna, friend
):
    r = client.patch("/profile", json={"emergency_email": "mum@example.com"}, headers=anna)
    assert r.status_code == 200, r.text
    assert client.post("/outings/current/help", json={}, headers=anna).status_code == 404
    go_out(client, anna)
    r = client.post("/outings/current/help", json={"location": FIX}, headers=anna)
    assert r.status_code == 201, r.text
    out = r.json()
    assert (out["office_told"], out["followers_told"], out["contact_told"]) == (2, 1, True)
    assert out["office"]["phone"].endswith("9876511111")
    for phone in (WARDEN_A, HEAD):
        [m] = sent_to(push, phone)
        assert m.urgent and m.title == "Help request: Anna"
        assert m.body.startswith("Sent ") and "Location and number are in Escalations." in m.body
        assert m.tag.startswith("help:") and m.ttl == 24 * 3600
    [m] = sent_to(push, FRIEND)
    assert m.urgent and m.title == "Help request: Anna" and "30.3" not in m.body
    assert m.tag.startswith("help:") and m.ttl == 24 * 3600
    assert m.body.startswith("Sent to the hostel office at ") and "Call them" in m.body
    assert sent_to(push, WARDEN_B) == [] and sent_to(push, ADMIN) == []
    [mail] = [m for m in mailer.outbox if m.to == "mum@example.com"]
    assert "Anna asked for help" in mail.subject and "30.3" not in mail.body
    assert "9876511111" in mail.body.replace(" ", "").replace("-", "")
    saved = db.execute(text("SELECT lat, lng, accuracy_m, mocked FROM help_requests")).one()
    assert tuple(saved) == (30.31234, 78.03456, 12.0, False)


def test_a_call_request_comes_on_safety_alerts(client, db, push, office, anna):
    """A warden who switched "Return reminders" off in Android's settings still gets it."""
    register_token(client, office["A"], WARDEN_A, safety=True)
    go_out(client, anna)
    assert client.post("/outings/current/call-me", headers=anna).status_code == 202
    [m] = sent_to(push, WARDEN_A)
    assert (m.channel, m.urgent) == ("safety-alerts", True)


def test_help_comes_on_safety_alerts_to_the_office_and_followers(
    client, db, push, office, anna, friend
):
    register_token(client, office["A"], WARDEN_A, safety=True)
    register_token(client, friend, FRIEND, safety=True)
    go_out(client, anna)
    r = client.post("/outings/current/help", json={"location": FIX}, headers=anna)
    assert r.status_code == 201, r.text
    shown = [(m.channel, m.urgent) for p in (WARDEN_A, FRIEND) for m in sent_to(push, p)]
    assert shown == [("safety-alerts", True)] * 2


def test_the_office_email_has_the_fix_but_no_name(client, db, push, mailer, admin, hostels, anna):
    staff(client, admin, "head@geu.ac.in", "Head Warden", "head_warden")  # no app
    go_out(client, anna)
    client.post("/outings/current/help", json={"location": {**FIX, "mocked": True}}, headers=anna)
    [mail] = mail_to(mailer, "head@geu.ac.in")
    assert "https://www.openstreetmap.org/?mlat=30.31234&mlon=78.03456" in mail.body
    assert "mock-location app" in mail.body
    assert "Anna" not in mail.body and "Anna" not in mail.subject


def test_the_office_sees_and_handles_help_in_its_hostels_only(client, db, push, office, anna):
    go_out(client, anna)
    client.post("/outings/current/help", json={"location": FIX}, headers=anna)
    [h] = client.get("/admin/help", headers=office["A"]).json()
    assert (h["name"], h["hostel"], h["lat"], h["returned"]) == (
        "Anna",
        "Hostel A",
        30.31234,
        False,
    )
    assert client.get("/admin/overview", headers=office["A"]).json()["open_help"] == 1
    assert client.get("/admin/help", headers=office["B"]).json() == []
    assert client.get("/admin/overview", headers=office["B"]).json()["open_help"] == 0
    assert client.get("/admin/help", headers=anna).status_code == 403
    r = client.post(f"/admin/help/{h['id']}/handle", json={}, headers=office["B"])
    assert r.status_code == 404
    r = client.post(f"/admin/help/{h['id']}/handle", json={"note": "Called"}, headers=office["A"])
    assert r.status_code == 204
    assert client.get("/admin/help", headers=office["A"]).json() == []
    [h] = client.get("/admin/help", params={"state": "all"}, headers=office["A"]).json()
    assert (h["handled_by"], h["note"]) == ("Warden A", "Called")
    assert audit(db, "help:handle") == [("anna@geu.ac.in (Anna)",)]


def test_help_is_rate_limited_and_works_without_a_location(client, db, push, office, anna):
    # Help is for a student who is out (and a refused ask doesn't use one up).
    assert client.post("/outings/current/help", json={}, headers=anna).status_code == 404
    go_out(client, anna)
    for _ in range(5):
        assert client.post("/outings/current/help", json={}, headers=anna).status_code == 201
    assert client.post("/outings/current/help", json={}, headers=anna).status_code == 429
    assert db.execute(text("SELECT count(*) FROM help_requests WHERE lat IS NULL")).scalar() == 5
    bad = {"location": {"lat": 91, "lng": 0, "accuracy_m": 5}}
    assert client.post("/outings/current/help", json=bad, headers=anna).status_code == 422


def test_the_fix_is_forgotten_after_a_day(client, db, push, office, anna):
    go_out(client, anna)
    client.post("/outings/current/help", json={"location": FIX}, headers=anna)
    db.execute(text("UPDATE help_requests SET created_at = now() - interval '25 hours'"))
    db.commit()
    run_sweep(client)
    assert db.execute(text("SELECT lat, lng, accuracy_m FROM help_requests")).one() == (
        None,
        None,
        None,
    )


# ---------- review and audit fixes (2026-11-08) ----------


class Log:
    """The order alerts went out in, pushes and emails together."""

    def __init__(self) -> None:
        self.sent: list[str] = []


class LoggedPush(Push):
    def __init__(self, log: Log) -> None:
        super().__init__()
        self.log = log

    async def send(self, tokens, message):
        self.log.sent.append(f"push {message.title}")
        return await super().send(tokens, message)


class LoggedMailer(Mailer):
    def __init__(self, log: Log) -> None:
        super().__init__()
        self.log = log

    async def send(self, email: Email) -> None:
        self.log.sent.append(f"email {email.subject}")
        await super().send(email)


class Hanging(Push):
    """A push service that doesn't answer for 5 s."""

    async def send(self, tokens, message):
        await asyncio.sleep(5)
        return await super().send(tokens, message)


PUSH_OR_EMAIL = OutboxMode.PUSH_OR_EMAIL


def queue(client, *alerts) -> list[int]:
    """Outbox rows added directly, each (key, kind, mode, user_id, urgent); the key is also the
    push title and the email subject, and every email is queued to queued@geu.ac.in."""

    async def add():
        async with client.app.state.sessionmaker() as session:
            ids = []
            for key, kind, mode, uid, urgent in alerts:
                found = await outbox.enqueue(
                    session,
                    key=key,
                    kind=kind,
                    mode=mode,
                    user_id=uid,
                    push=None
                    if mode is OutboxMode.EMAIL
                    else PushMessage(key, "Body", urgent=urgent),
                    email=None
                    if mode is OutboxMode.PUSH
                    else Email("queued@geu.ac.in", key, "Body"),
                )
                ids.append(found)
            await session.commit()
            return ids

    return client.portal.call(add)


def deliver(client, push, mailer, budget=outbox.BUDGET_SECONDS) -> outbox.Delivery:
    state = client.app.state
    return client.portal.call(outbox.deliver, state.sessionmaker, push, mailer, None, budget)


def by_key(db) -> dict:
    return {r.key: r for r in rows(db)}


def test_safety_alerts_go_first_and_fresh_ones_before_retries(client, db, admin, anna):
    log = Log()
    anna_id = user_id(client, admin, "anna@geu.ac.in")
    queue(
        client,
        ("retry-notice", "notice", PUSH_OR_EMAIL, anna_id, False),
        ("fresh-notice", "notice", PUSH_OR_EMAIL, anna_id, False),
        ("retry-recall", "recall", PUSH_OR_EMAIL, anna_id, True),
        ("contact", "help_contact", OutboxMode.EMAIL, None, False),
        ("recall", "recall", PUSH_OR_EMAIL, anna_id, True),
    )
    db.execute(text("UPDATE alert_outbox SET attempts = 2 WHERE key LIKE 'retry-%'"))
    db.commit()
    assert deliver(client, LoggedPush(log), LoggedMailer(log)).sent == 5
    assert log.sent == [
        "email contact",
        "push recall",
        "push retry-recall",
        "push fresh-notice",
        "push retry-notice",
    ]


def test_after_a_push_failure_a_pass_stops_trying_push(client, db, admin, office, anna):
    push, mailer = Push(), Mailer()
    push.down = True
    head_id = user_id(client, admin, "head@geu.ac.in")
    anna_id = user_id(client, admin, "anna@geu.ac.in")
    queue(
        client,
        ("esc-1", "escalation", OutboxMode.PUSH, head_id, True),
        ("esc-2", "escalation", OutboxMode.PUSH, head_id, True),
        ("notice", "notice", PUSH_OR_EMAIL, anna_id, False),
        ("late", "late_alert", PUSH_OR_EMAIL, anna_id, True),
        ("esc-mail", "escalation", OutboxMode.EMAIL, None, True),
    )
    deliver(client, push, mailer)
    assert [m.title for _, m in push.outbox] == ["esc-1"]  # one failure, then no more push
    # The urgent alert is emailed without trying push; the email-only one goes as usual.
    assert sorted(m.subject for m in mailer.outbox if m.idempotency_key) == ["esc-mail", "late"]
    found = by_key(db)
    assert found["esc-1"].attempts == 1 and found["esc-1"].sent_at is None
    assert (found["esc-2"].attempts, found["notice"].attempts) == (0, 0)  # untried: next pass
    assert found["late"].sent_at is not None and found["esc-mail"].sent_at is not None


def test_a_hanging_push_service_cannot_hold_a_pass_past_its_budget(client, db, admin, anna):
    anna_id = user_id(client, admin, "anna@geu.ac.in")
    queue(
        client,
        ("recall", "recall", PUSH_OR_EMAIL, anna_id, True),
        ("notice", "notice", PUSH_OR_EMAIL, anna_id, False),
    )
    mailer = Mailer()
    started = time.monotonic()
    deliver(client, Hanging(), mailer, budget=0.5)
    assert time.monotonic() - started < 3
    # The urgent one still went out, by email; the notice waits for the next pass.
    assert [m.subject for m in mail_to(mailer, "anna@geu.ac.in")] == ["recall"]
    assert by_key(db)["notice"].attempts == 0


def test_the_last_try_of_a_push_or_email_alert_is_emailed(client, db, admin, anna):
    push, mailer = Push(), Mailer()
    push.down = True
    anna_id = user_id(client, admin, "anna@geu.ac.in")
    queue(client, ("notice", "notice", PUSH_OR_EMAIL, anna_id, False))
    db.execute(text("UPDATE alert_outbox SET attempts = :n"), {"n": outbox.MAX_ATTEMPTS - 1})
    db.commit()
    assert deliver(client, push, mailer).sent == 1
    assert [m.subject for m in mail_to(mailer, "anna@geu.ac.in")] == ["notice"]
    [row] = rows(db)
    assert row.sent_at is not None and row.failed_at is None and row.payload == {}


def test_a_notice_for_a_phone_whose_sign_in_ended_is_emailed(client, db, push, mailer, admin, anna):
    """Push skips a phone whose sign-in ran out (security audit run-15), so that phone is no
    app: the notice is emailed instead of being "sent" to nobody."""
    anna_id = user_id(client, admin, "anna@geu.ac.in")
    db.execute(
        text(
            "UPDATE refresh_tokens SET expires_at = now() - interval '1 minute' WHERE user_id = :u"
        ),
        {"u": anna_id},
    )
    db.commit()
    queue(client, ("notice", "notice", PUSH_OR_EMAIL, anna_id, False))
    assert deliver(client, push, mailer).sent == 1
    assert sent_to(push, ANNA) == []
    assert [m.subject for m in mail_to(mailer, "anna@geu.ac.in")] == ["notice"]


def _no_app(client, db, admin, email: str):
    """The person's sign-ins have run out, so push has no phone: notices go by email."""
    uid = user_id(client, admin, email)
    db.execute(
        text(
            "UPDATE refresh_tokens SET expires_at = now() - interval '1 minute' WHERE user_id = :u"
        ),
        {"u": uid},
    )
    db.commit()
    return uid


def deliver_capped(client, push, mailer, per_day: int) -> outbox.Delivery:
    state = client.app.state
    budget = outbox.NoticeBudget(state.limiter, per_day)
    return client.portal.call(
        lambda: outbox.deliver(state.sessionmaker, push, mailer, notices=budget)
    )


def test_notice_email_stops_at_its_daily_cap(client, db, push, mailer, admin, anna):
    """Notices emailed to people without the app share one daily cap, so a flood of them can't
    use up the provider quota safety email depends on (audit run-25 NV)."""
    anna_id = _no_app(client, db, admin, "anna@geu.ac.in")
    queue(client, *[(f"notice {n}", "notice", PUSH_OR_EMAIL, anna_id, False) for n in range(3)])
    got = deliver_capped(client, push, mailer, per_day=2)
    assert (got.sent, got.dropped) == (2, 1)
    assert len(mail_to(mailer, "anna@geu.ac.in")) == 2
    [over] = db.execute(
        text("SELECT failed_at, last_error, payload FROM alert_outbox WHERE sent_at IS NULL")
    ).all()
    assert over.failed_at is not None and over.last_error == outbox.OVER_NOTICE_BUDGET
    assert over.payload == {}


def test_safety_email_is_never_capped(client, db, push, mailer, admin, anna):
    anna_id = _no_app(client, db, admin, "anna@geu.ac.in")
    queue(client, ("notice", "notice", PUSH_OR_EMAIL, anna_id, False))
    assert deliver_capped(client, push, mailer, per_day=1).sent == 1  # the cap is used up
    queue(
        client,
        ("late", "late_alert", PUSH_OR_EMAIL, anna_id, True),
        ("contact", "help_contact", OutboxMode.EMAIL, None, False),
    )
    got = deliver_capped(client, push, mailer, per_day=1)
    assert (got.sent, got.dropped) == (2, 0)
    alerts = [m.subject for m in mailer.outbox if m.idempotency_key]  # not sign-up codes
    assert sorted(alerts) == ["contact", "late", "notice"]


def test_safety_is_decided_by_kind_not_by_being_email_only(client, db, push, mailer, admin, anna):
    """Escalations and Help to a contact go uncounted; an email-only kind that isn't safety
    mail ("password changed", which a user can trigger again and again) is counted (audit
    run-27 NV)."""
    anna_id = user_id(client, admin, "anna@geu.ac.in")
    queue(
        client,
        *[(f"changed {n}", "password_changed", OutboxMode.EMAIL, anna_id, False) for n in range(4)],
        ("escalation", "escalation", OutboxMode.EMAIL, anna_id, False),
        ("contact", "help_contact", OutboxMode.EMAIL, None, False),
    )
    got = deliver_capped(client, push, mailer, per_day=10)
    per_account = outbox.ACCOUNT_MAIL_PER_ACCOUNT_PER_DAY
    assert (got.sent, got.dropped) == (per_account + 2, 4 - per_account)
    sent = sorted(m.subject for m in mailer.outbox if m.idempotency_key)
    assert "escalation" in sent and "contact" in sent
    assert [k for k, e, _ in dropped(db)] == ["password_changed"] * (4 - per_account)


def test_the_office_digest_is_named_as_safety_mail():
    from app.services.error_reports import DIGEST_KIND

    assert DIGEST_KIND in outbox.SAFETY_EMAIL_KINDS


def test_account_mail_shares_the_sign_in_email_budget(client, db, push, mailer, admin, anna):
    """Counted with sign-up codes and resets, so together they still leave the provider's
    headroom for safety email (config.py)."""
    state = client.app.state
    anna_id = user_id(client, admin, "anna@geu.ac.in")
    queue(
        client,
        *[(f"changed {n}", "password_changed", OutboxMode.EMAIL, anna_id, False) for n in range(2)],
    )
    # The sign-up codes the fixtures emailed are counted there already: room for one more.
    used = db.execute(
        text("SELECT count(*) FROM rate_limit_hits WHERE scope = :s"),
        {"s": outbox.SIGN_IN_EMAIL_SCOPE},
    ).scalar_one()
    assert used > 0
    budget = outbox.NoticeBudget(state.limiter, 10, sign_in_per_day=used + 1)
    got = client.portal.call(
        lambda: outbox.deliver(state.sessionmaker, push, mailer, notices=budget)
    )
    assert (got.sent, got.dropped) == (1, 1)


def test_account_mail_counts_in_the_scope_sign_in_email_uses():
    from app.api.auth import _email_budgets
    from app.config import Settings

    settings = Settings.model_construct(auth_emails_per_day=80, auth_emails_per_ip_per_day=None)
    scopes = [scope for scope, key, _ in _email_budgets(settings, "a@geu.ac.in", "1.2.3.4")]
    assert outbox.SIGN_IN_EMAIL_SCOPE in scopes


def test_account_mail_and_notices_do_not_share_a_budget(client, db, push, mailer, admin, anna):
    """A flood of notices can't hold back "password changed", nor the other way round."""
    anna_id = _no_app(client, db, admin, "anna@geu.ac.in")
    queue(
        client,
        ("notice", "notice", PUSH_OR_EMAIL, anna_id, False),
        ("changed", "password_changed", OutboxMode.EMAIL, anna_id, False),
    )
    got = deliver_capped(client, push, mailer, per_day=1)
    assert (got.sent, got.dropped) == (2, 0)


def test_a_failed_notice_email_gives_its_place_back(client, db, push, admin, anna):
    anna_id = _no_app(client, db, admin, "anna@geu.ac.in")
    queue(client, ("notice", "notice", PUSH_OR_EMAIL, anna_id, False))
    flaky = Mailer()
    flaky.failures = 1
    assert deliver_capped(client, push, flaky, per_day=1).retrying == 1
    db.execute(text("UPDATE alert_outbox SET next_attempt_at = now()"))
    db.commit()
    assert deliver_capped(client, push, flaky, per_day=1).sent == 1


def test_the_sweep_sends_notices_within_the_cap(client, db, push, mailer, admin, anna):
    anna_id = _no_app(client, db, admin, "anna@geu.ac.in")
    queue(client, *[(f"notice {n}", "notice", PUSH_OR_EMAIL, anna_id, False) for n in range(2)])
    state = client.app.state
    budget = outbox.NoticeBudget(state.limiter, 1)
    client.portal.call(
        lambda: sweep(state.sessionmaker, state.hub, push, mailer, "", notices=budget)
    )
    assert len(mail_to(mailer, "anna@geu.ac.in")) == 1


def test_the_app_caps_notice_email_from_settings(client):
    budget = client.app.state.notice_budget
    assert budget.per_day == client.app.state.settings.notice_emails_per_day == 10
    assert budget.sign_in_per_day == client.app.state.settings.auth_emails_per_day


def test_a_queued_alert_follows_an_email_change(client, db, push, mailer, admin, anna):
    anna_id = user_id(client, admin, "anna@geu.ac.in")
    queue(client, ("late", "late_alert", PUSH_OR_EMAIL, anna_id, True))
    r = client.patch(f"/admin/users/{anna_id}", json={"email": "anna.k@geu.ac.in"}, headers=admin)
    assert r.status_code == 200, r.text
    deliver(client, push, mailer)  # signed out everywhere, so no phone: emailed
    assert mail_to(mailer, "queued@geu.ac.in") == []
    assert [m.subject for m in mail_to(mailer, "anna.k@geu.ac.in")] == ["late"]


def test_queued_help_alerts_skip_staff_turned_off_and_followers_cut_off(
    client, db, push, mailer, admin, office, anna, friend
):
    go_out(client, anna)
    client.app.state.push = None  # queued, not sent yet
    r = client.post("/outings/current/help", json={"location": FIX}, headers=anna)
    assert r.status_code == 201, r.text
    warden = user_id(client, admin, "warden.a@geu.ac.in")
    r = client.post(f"/admin/users/{warden}/active", json={"on": False}, headers=admin)
    assert r.status_code == 200, r.text
    db.execute(text("UPDATE share_viewers SET status = 'revoked', revoked_at = now()"))
    db.commit()
    deliver(client, push, mailer)
    assert len(sent_to(push, HEAD)) == 1
    assert sent_to(push, FRIEND) == [] and mail_to(mailer, "friend@geu.ac.in") == []
    assert sent_to(push, WARDEN_A) == [] and mail_to(mailer, "warden.a@geu.ac.in") == []
    given_up = db.execute(
        text("SELECT kind, payload FROM alert_outbox WHERE failed_at IS NOT NULL ORDER BY kind")
    ).all()
    assert [(k, p) for k, p in given_up] == [("help_follower", {}), ("help_office", {})]


def queue_help(client, headers) -> None:
    """The student goes out and presses Help while push is off: the alerts wait, unsent."""
    go_out(client, headers)
    client.app.state.push = None
    r = client.post("/outings/current/help", json={"location": FIX}, headers=headers)
    assert r.status_code == 201, r.text


def set_role(client, admin, email, role, hostel_ids=()):
    r = client.post(
        f"/admin/users/{user_id(client, admin, email)}/role",
        json={"role": role, "hostel_ids": list(hostel_ids)},
        headers=admin,
    )
    assert r.status_code == 200, r.text


def dropped(db) -> list[tuple[str, str, dict]]:
    found = db.execute(
        text(
            "SELECT kind, last_error, payload FROM alert_outbox "
            "WHERE failed_at IS NOT NULL ORDER BY kind"
        )
    ).all()
    return [(kind, error, payload) for kind, error, payload in found]


def test_a_queued_office_alert_skips_a_warden_moved_to_another_hostel(
    client, db, push, mailer, admin, hostels, office, anna
):
    queue_help(client, anna)
    set_role(client, admin, "warden.a@geu.ac.in", "warden", [hostels["B"]])
    deliver(client, push, mailer)
    assert sent_to(push, WARDEN_A) == [] and mail_to(mailer, "warden.a@geu.ac.in") == []
    assert len(sent_to(push, HEAD)) == 1  # every-hostel staff still get it
    assert dropped(db) == [("help_office", outbox.NO_LONGER_ELIGIBLE, {})]


def test_a_queued_office_alert_reaches_a_warden_who_still_covers_the_hostel(
    client, db, push, mailer, admin, hostels, office, anna
):
    queue_help(client, anna)
    set_role(client, admin, "warden.a@geu.ac.in", "warden", [hostels["A"], hostels["B"]])
    deliver(client, push, mailer)
    assert len(sent_to(push, WARDEN_A)) == 1
    assert dropped(db) == []


def test_a_queued_office_alert_skips_a_head_warden_made_warden_of_another_hostel(
    client, db, push, mailer, admin, hostels, office, anna
):
    queue_help(client, anna)
    set_role(client, admin, "head@geu.ac.in", "warden", [hostels["B"]])
    deliver(client, push, mailer)
    assert sent_to(push, HEAD) == [] and mail_to(mailer, "head@geu.ac.in") == []
    assert len(sent_to(push, WARDEN_A)) == 1
    assert dropped(db) == [("help_office", outbox.NO_LONGER_ELIGIBLE, {})]


def test_a_queued_escalation_skips_a_warden_moved_to_another_hostel(
    client, db, push, mailer, admin, hostels, office, anna
):
    go_out(client, anna)
    late_41(db)
    client.app.state.push = None  # queued, not sent yet
    assert run_sweep(client).escalated == 1
    set_role(client, admin, "warden.a@geu.ac.in", "warden", [hostels["B"]])
    deliver(client, push, mailer)
    assert sent_to(push, WARDEN_A) == [] and mail_to(mailer, "warden.a@geu.ac.in") == []
    assert [m.title for m in sent_to(push, HEAD)] == [OPENED]
    assert len(mail_to(mailer, "head@geu.ac.in")) == 1
    # Their push and their email, both given up.
    assert dropped(db) == [("escalation", outbox.NO_LONGER_ELIGIBLE, {})] * 2


def test_a_queued_batch_of_escalations_reaches_a_warden_who_covers_any_of_its_hostels(
    client, db, push, mailer, admin, hostels, office, anna, bina
):
    """One push tells of the whole batch (Anna's in A, Bina's in B): a warden moved from A to
    B still looks after one of them."""
    go_out(client, anna)
    go_out(client, bina)
    late_41(db)
    client.app.state.push = None
    assert run_sweep(client).escalated == 2
    set_role(client, admin, "warden.a@geu.ac.in", "warden", [hostels["B"]])
    deliver(client, push, mailer)
    assert [m.title for m in sent_to(push, WARDEN_A)] == [OPENED]
    assert dropped(db) == []


def test_an_office_alert_queued_without_its_hostels_is_still_sent(
    client, db, push, mailer, admin, hostels, office, anna
):
    """Rows queued before hostels were saved with the alert have none: they go as before."""
    queue_help(client, anna)
    changed = db.execute(
        text("UPDATE alert_outbox SET payload = payload - 'hostels' WHERE payload ? 'hostels'")
    )
    db.commit()
    assert changed.rowcount == 2  # the warden's and the head warden's
    set_role(client, admin, "warden.a@geu.ac.in", "warden", [hostels["B"]])
    deliver(client, push, mailer)
    assert len(sent_to(push, WARDEN_A)) == 1 and len(sent_to(push, HEAD)) == 1
    assert dropped(db) == []


def test_an_office_alert_about_no_hostel_goes_to_every_hostel_staff_only(
    client, db, push, mailer, admin, hostels, office
):
    """A student with no hostel is looked after by the head wardens and admins: "no hostel"
    is saved with the alert, and is not the same as nothing saved."""

    people = [user_id(client, admin, e) for e in ("warden.a@geu.ac.in", "head@geu.ac.in")]

    async def add():
        async with client.app.state.sessionmaker() as session:
            for person in people:
                await outbox.enqueue(
                    session,
                    key=f"no-hostel:{person}",
                    kind="call_me",
                    mode=OutboxMode.PUSH,
                    user_id=uuid.UUID(person),
                    push=PushMessage("Call requested", "Body"),
                    staff_only=True,
                    hostels=[None],
                )
            await session.commit()

    client.portal.call(add)
    stored = db.execute(text("SELECT payload -> 'hostels' FROM alert_outbox")).scalars().all()
    assert stored == [[], []]
    deliver(client, push, mailer)
    assert sent_to(push, WARDEN_A) == [] and len(sent_to(push, HEAD)) == 1
    assert dropped(db) == [("call_me", outbox.NO_LONGER_ELIGIBLE, {})]


def test_a_claim_lapses_when_the_claimer_is_turned_off(
    client, db, push, admin, hostels, office, anna
):
    e_id = escalate(client, db, push, anna)
    other = staff(client, admin, "warden.a2@geu.ac.in", "Warden A2", "warden", [hostels["A"]])
    client.post(f"/admin/escalations/{e_id}/claim", headers=office["A"])
    # Turned off behind the API's back: the sweep and release still ignore the claim.
    db.execute(text("UPDATE users SET deactivated_at = now() WHERE email = 'warden.a@geu.ac.in'"))
    db.commit()
    opened_ago(db, 31)
    assert run_sweep(client).followed_up == 1
    [m] = sent_to(push, HEAD)
    assert m.title == "Escalation unclaimed: 30 min"
    assert db.execute(text("SELECT claimed_by FROM escalations")).scalar_one() is None
    # A co-warden may take over such a claim, or give it back.
    lapsed = (
        "UPDATE escalations SET claimed_by = "
        "(SELECT id FROM users WHERE email = 'warden.a@geu.ac.in')"
    )
    db.execute(text(lapsed))
    db.commit()
    assert client.post(f"/admin/escalations/{e_id}/claim", headers=other).status_code == 204
    [e] = client.get("/admin/escalations", headers=other).json()
    assert e["claimed_by"] == "Warden A2"
    db.execute(text(lapsed))
    db.commit()
    assert client.delete(f"/admin/escalations/{e_id}/claim", headers=other).status_code == 204
    assert db.execute(text("SELECT claimed_by FROM escalations")).scalar_one() is None


def test_a_claim_lapses_when_the_claimer_no_longer_covers_the_hostel(
    client, db, push, admin, hostels, office, anna
):
    e_id = escalate(client, db, push, anna)
    client.post(f"/admin/escalations/{e_id}/claim", headers=office["A"])
    warden = user_id(client, admin, "warden.a@geu.ac.in")
    claimed = "SELECT claimed_by IS NOT NULL FROM escalations"
    # Given hostel B as well: still covers A, so the claim stays.
    body = {"role": "warden", "hostel_ids": [hostels["A"], hostels["B"]]}
    assert client.post(f"/admin/users/{warden}/role", json=body, headers=admin).status_code == 200
    assert db.execute(text(claimed)).scalar_one()
    body = {"role": "warden", "hostel_ids": [hostels["B"]]}
    assert client.post(f"/admin/users/{warden}/role", json=body, headers=admin).status_code == 200
    assert not db.execute(text(claimed)).scalar_one()
    # Their hostel deleted: the hostel's warden's claim goes.
    other = staff(client, admin, "warden.a2@geu.ac.in", "Warden A2", "warden", [hostels["A"]])
    assert client.post(f"/admin/escalations/{e_id}/claim", headers=other).status_code == 204
    assert client.delete(f"/admin/hostels/{hostels['A']}", headers=admin).status_code == 200
    assert not db.execute(text(claimed)).scalar_one()
    # Turned off: the claim goes too.
    client.post(f"/admin/escalations/{e_id}/claim", headers=office["head"])
    assert db.execute(text(claimed)).scalar_one()
    head = user_id(client, admin, "head@geu.ac.in")
    r = client.post(f"/admin/users/{head}/active", json={"on": False}, headers=admin)
    assert r.status_code == 200, r.text
    assert not db.execute(text(claimed)).scalar_one()


def test_re_alerts_stop_at_the_cap(client, db, push, office, anna):
    escalate(client, db, push, anna)
    db.execute(
        text("UPDATE escalations SET handed_over_at = now(), realerts = :n"),
        {"n": escalations.MAX_REALERTS - 1},
    )
    db.commit()
    opened_ago(db, 300, realerted=16)
    assert run_sweep(client).followed_up == 1  # the last one
    opened_ago(db, 320, realerted=16)
    assert run_sweep(client).followed_up == 0
    assert len(sent_to(push, HEAD)) == 1


def test_a_long_notice_keeps_the_count_and_hostel_in_the_audit(
    client, db, push, office, hostels, bina
):
    go_out(client, bina)
    r = client.post(
        "/admin/notices",
        json={"message": "x" * 200, "hostel_id": hostels["B"]},
        headers=office["head"],
    )
    assert r.json() == {"sent": 1}
    [(target,)] = audit(db, "notice:send")
    assert target == "1 out, Hostel B"


def test_help_contact_mail_is_capped_per_address_and_per_student(
    client, db, push, mailer, clock, office, anna
):
    def contact_told() -> bool:
        r = client.post("/outings/current/help", json={}, headers=anna)
        assert r.status_code == 201, r.text
        return r.json()["contact_told"]

    def contact(address):
        r = client.patch("/profile", json={"emergency_email": address}, headers=anna)
        assert r.status_code == 200, r.text

    go_out(client, anna)
    contact("mum@example.com")
    assert [contact_told() for _ in range(5)] == [True] * 5  # Help allows 5 an hour
    clock.advance(3601)
    assert contact_told() is False  # 5 a day to one inbox, plus-tags and case alike
    contact("Mum+help@Example.com")
    assert contact_told() is False
    contact("dad@example.com")
    assert [contact_told() for _ in range(3)] == [True] * 3
    clock.advance(3601)
    assert [contact_told() for _ in range(2)] == [True] * 2  # the student's 10th today
    contact("aunt@example.com")
    assert contact_told() is False  # 10 a day from one student
    assert len(mail_to(mailer, "mum@example.com")) == 5
    assert len(mail_to(mailer, "dad@example.com")) == 5
    # The office was told every time all the same.
    assert len(sent_to(push, WARDEN_A)) == 13


def test_the_outbox_key_never_holds_the_contact_address(client, db, push, mailer, office, anna):
    client.patch("/profile", json={"emergency_email": "mum@example.com"}, headers=anna)
    go_out(client, anna)
    client.post("/outings/current/help", json={}, headers=anna)
    [key] = db.execute(text("SELECT key FROM alert_outbox WHERE kind = 'help_contact'")).scalars()
    assert "@" not in key and "mum" not in key


def test_a_failed_send_logs_no_address_or_provider_answer(client, db, admin, anna, caplog):
    class Refusing(Mailer):
        async def send(self, email: Email) -> None:
            raise RuntimeError(f"Resend answered 422: {email.to} is not allowed")

    queue(client, ("contact", "help_contact", OutboxMode.EMAIL, None, False))
    deliver(client, Push(), Refusing())
    assert "queued@geu.ac.in" not in caplog.text and "Resend answered" not in caplog.text
    assert "RuntimeError" in caplog.text


def test_the_export_holds_help_requests_and_escalation_calls(client, db, push, office, anna):
    e_id = escalate(client, db, push, anna)
    client.post("/outings/current/help", json={"location": FIX}, headers=anna)
    client.post(
        f"/admin/escalations/{e_id}/calls",
        json={"outcome": "reached_contact", "note": "Office note"},
        headers=office["A"],
    )
    data = client.get("/profile/export", headers=anna).json()
    [h] = data["help_requests"]
    assert (h["hostel"], h["lat"], h["lng"]) == ("Hostel A", 30.31234, 78.03456)
    assert h["handled_at"] is None
    [outing] = data["outings"]
    assert [c["outcome"] for c in outing["escalation_calls"]] == ["reached_contact"]
    assert "Office note" not in json.dumps(data) and "Warden A" not in json.dumps(data)


def test_staff_cannot_set_a_hostel_of_their_own(client, db, office, hostels):
    r = client.patch("/profile", json={"hostel_id": hostels["B"]}, headers=office["A"])
    assert r.status_code == 200 and r.json()["hostel_id"] is None


def test_an_open_help_request_blocks_deleting_the_account_and_deleting_cancels_its_alerts(
    client, db, push, mailer, office, anna
):
    client.patch("/profile", json={"emergency_email": "mum@example.com"}, headers=anna)
    go_out(client, anna)
    client.app.state.push = None  # queued, not sent yet
    client.post("/outings/current/help", json={"location": FIX}, headers=anna)
    assert client.post("/outings/current/return", headers=anna).status_code == 200
    r = client.post("/auth/delete-account", json={"password": PASSWORD}, headers=anna)
    assert r.status_code == 409 and r.json()["detail"] == accounts.HELP_OPEN
    [h] = client.get("/admin/help", headers=office["A"]).json()
    client.post(f"/admin/help/{h['id']}/handle", json={}, headers=office["A"])
    r = client.post("/auth/delete-account", json={"password": PASSWORD}, headers=anna)
    assert r.status_code == 204, r.text
    deliver(client, push, mailer)
    assert push.outbox == [] and mail_to(mailer, "mum@example.com") == []
    assert all(r.payload == {} and r.sent_at is None for r in rows(db))
