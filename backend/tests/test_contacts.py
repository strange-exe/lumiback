"""Contacts: owner-initiated, invitee-accepted, removable from either side, no enumeration."""

import threading
import time

import pytest
from sqlalchemy import text

from app.services import outbox
from tests import test_alerts as base
from tests.helpers import befriend, register, signup
from tests.test_alerts import mail_to, rows, sent_to, token

many_sign_ups, push, mailer = base.many_sign_ups, base.push, base.mailer


def _strip_volatile(contact: dict) -> dict:
    return {k: v for k, v in contact.items() if k not in {"id", "created_at", "email"}}


def test_invite_looks_identical_for_existing_and_unknown_accounts(client, db):
    """A12: inviting reveals nothing about whether the email is registered. Only the existing,
    verified, active account is told (N1), after the same answer."""
    riya_user, riya = signup(client, "riya@example.com")
    arjun_user = register(client, "arjun@example.com")
    register(client, "unverified@example.com", verified=False)
    signup(client, "off@example.com")
    db.execute(text("UPDATE users SET deactivated_at = now() WHERE email = 'off@example.com'"))
    db.commit()

    existing = client.post("/contacts", json={"email": "arjun@example.com"}, headers=riya)
    answers = [
        client.post("/contacts", json={"email": email}, headers=riya)
        for email in ("nobody@example.com", "unverified@example.com", "off@example.com")
    ]
    for unknown in answers:
        assert existing.status_code == unknown.status_code == 202
        assert _strip_volatile(existing.json()) == _strip_volatile(unknown.json())
        assert existing.headers.keys() == unknown.headers.keys()
    assert existing.json()["person"] is None

    listed = client.get("/contacts", headers=riya).json()["outgoing"]
    assert [_strip_volatile(c) for c in listed] == [_strip_volatile(answers[0].json())] * 4
    assert notices(db) == [
        (f"contact-invite:{riya_user['id']}:{arjun_user['id']}", "contact_invite", "push_or_email")
    ]


def test_invite_is_idempotent_and_case_insensitive(client):
    _, riya = signup(client, "riya@example.com")
    first = client.post("/contacts", json={"email": "Arjun@Example.com"}, headers=riya).json()
    again = client.post("/contacts", json={"email": "arjun@example.com"}, headers=riya).json()
    assert first["id"] == again["id"]
    assert first["email"] == "arjun@example.com"


def test_cannot_add_yourself(client):
    _, riya = signup(client, "riya@example.com")
    r = client.post("/contacts", json={"email": "RIYA@example.com"}, headers=riya)
    assert r.status_code == 422


def test_invitee_sees_and_accepts_the_invite(client):
    riya_user, riya = signup(client, "riya@example.com", "Riya")
    arjun_user, arjun = signup(client, "arjun@example.com", "Arjun")
    invite = client.post("/contacts", json={"email": "arjun@example.com"}, headers=riya).json()

    incoming = client.get("/contacts", headers=arjun).json()["incoming"]
    assert [(c["id"], c["owner"]["name"], c["status"]) for c in incoming] == [
        (invite["id"], "Riya", "pending")
    ]

    r = client.post(f"/contacts/{invite['id']}/accept", headers=arjun)
    assert r.status_code == 200
    assert r.json()["status"] == "accepted"

    outgoing = client.get("/contacts", headers=riya).json()["outgoing"][0]
    assert outgoing["status"] == "accepted"
    assert outgoing["person"] == {
        "id": arjun_user["id"],
        "name": "Arjun",
        "email": arjun_user["email"],
    }


def test_invite_reaches_someone_who_registers_later(client):
    _, riya = signup(client, "riya@example.com")
    invite = client.post("/contacts", json={"email": "late@example.com"}, headers=riya).json()
    _, late = signup(client, "late@example.com")
    assert client.post(f"/contacts/{invite['id']}/accept", headers=late).status_code == 200


def test_accepting_a_second_invite_from_the_same_owner_keeps_the_first(client, db):
    """The office changed Arjun's address after Riya invited both: no 500, one row left."""
    _, riya = signup(client, "riya@example.com", "Riya")
    _, arjun = signup(client, "arjun@example.com", "Arjun")
    first = client.post("/contacts", json={"email": "arjun@example.com"}, headers=riya).json()
    second = client.post("/contacts", json={"email": "arjun.m@example.com"}, headers=riya).json()
    assert client.post(f"/contacts/{first['id']}/accept", headers=arjun).status_code == 200
    db.execute(text("UPDATE users SET email = 'arjun.m@example.com' WHERE name = 'Arjun'"))
    db.commit()

    r = client.post(f"/contacts/{second['id']}/accept", headers=arjun)
    assert r.status_code == 200, r.text
    assert (r.json()["id"], r.json()["status"], r.json()["owner"]["name"]) == (
        first["id"],
        "accepted",
        "Riya",
    )
    assert db.execute(text("SELECT id::text, status FROM contacts")).all() == [
        (first["id"], "accepted")
    ]


def test_only_the_invited_person_can_accept(client):
    _, riya = signup(client, "riya@example.com")
    _, mallory = signup(client, "mallory@example.com")
    invite = client.post("/contacts", json={"email": "arjun@example.com"}, headers=riya).json()

    assert client.post(f"/contacts/{invite['id']}/accept", headers=mallory).status_code == 404
    assert client.post(f"/contacts/{invite['id']}/accept", headers=riya).status_code == 404


def test_users_cannot_see_other_peoples_contacts(client):
    _, riya = signup(client, "riya@example.com")
    _, mallory = signup(client, "mallory@example.com")
    client.post("/contacts", json={"email": "arjun@example.com"}, headers=riya)
    assert client.get("/contacts", headers=mallory).json() == {"outgoing": [], "incoming": []}


def test_either_side_can_remove(client):
    _, riya = signup(client, "riya@example.com")
    _, arjun = signup(client, "arjun@example.com")
    _, mallory = signup(client, "mallory@example.com")

    first = client.post("/contacts", json={"email": "arjun@example.com"}, headers=riya).json()
    assert client.delete(f"/contacts/{first['id']}", headers=mallory).status_code == 404
    assert client.delete(f"/contacts/{first['id']}", headers=arjun).status_code == 204  # decline

    second = client.post("/contacts", json={"email": "arjun@example.com"}, headers=riya).json()
    client.post(f"/contacts/{second['id']}/accept", headers=arjun)
    assert client.delete(f"/contacts/{second['id']}", headers=riya).status_code == 204
    assert client.get("/contacts", headers=arjun).json()["incoming"] == []


@pytest.mark.parametrize("who", ["owner", "invitee"])
def test_removing_a_contact_revokes_their_live_access(client, db, who):
    _, riya = signup(client, "riya@example.com")
    arjun_user, arjun = signup(client, "arjun@example.com")
    invite = client.post("/contacts", json={"email": "arjun@example.com"}, headers=riya).json()
    client.post(f"/contacts/{invite['id']}/accept", headers=arjun)
    share = client.post(
        "/sessions", json={"source": "app", "viewer_user_ids": [arjun_user["id"]]}, headers=riya
    ).json()
    assert client.get(f"/sessions/{share['id']}", headers=arjun).status_code == 200

    remover = riya if who == "owner" else arjun
    assert client.delete(f"/contacts/{invite['id']}", headers=remover).status_code == 204
    status = db.execute(text("SELECT status FROM share_viewers")).scalar_one()
    assert status == "revoked"
    gone = client.get(f"/sessions/{share['id']}", headers=arjun)
    assert (gone.status_code, gone.json()["detail"]) == (403, "Your access to this session ended")
    assert client.get("/sessions/watching", headers=arjun).json() == []


def test_a_share_started_while_a_contact_is_removed_does_not_grant_them(client, db):
    """The removal (uncommitted) has deleted the contact but its revoke can only reach viewer
    rows already committed: a share picking that contact waits for the removal and is then
    refused, instead of granting a viewer row the revoke never saw."""
    _, riya = signup(client, "riya@example.com")
    arjun_user, arjun = signup(client, "arjun@example.com")
    invite = client.post("/contacts", json={"email": "arjun@example.com"}, headers=riya).json()
    assert client.post(f"/contacts/{invite['id']}/accept", headers=arjun).status_code == 200
    db.execute(text("DELETE FROM contacts WHERE id = :c"), {"c": invite["id"]})

    result: dict = {}
    worker = threading.Thread(
        target=lambda: result.update(
            r=client.post(
                "/sessions",
                json={"source": "app", "viewer_user_ids": [arjun_user["id"]]},
                headers=riya,
            )
        )
    )
    worker.start()
    time.sleep(0.5)
    blocked = worker.is_alive()
    db.commit()
    worker.join(timeout=10)

    assert blocked, "the share should wait for the removal in flight"
    assert (result["r"].status_code, result["r"].json()) == (
        422,
        {"detail": "You can only share with your accepted contacts"},
    )
    assert db.execute(text("SELECT count(*) FROM share_viewers")).scalar_one() == 0


CAP = "You can have up to 50 share contacts. Remove one to add another."


def test_share_contacts_are_capped_at_50_counting_pending_invites(client, db):
    riya_user, riya = signup(client, "riya@example.com")
    _, arjun = signup(client, "arjun@example.com")
    befriend(client, riya, "arjun@example.com", arjun)  # one accepted
    db.execute(  # and 49 pending (past the hourly invite limit)
        text(
            "INSERT INTO contacts (owner_id, contact_email) "
            "SELECT :r, 'p' || n || '@example.com' FROM generate_series(1, 49) AS n"
        ),
        {"r": riya_user["id"]},
    )
    db.commit()

    r = client.post("/contacts", json={"email": "one-more@example.com"}, headers=riya)
    assert (r.status_code, r.json()) == (422, {"detail": CAP})
    # Checked after the domain and self checks.
    r = client.post("/contacts", json={"email": "riya@example.com"}, headers=riya)
    assert r.json() == {"detail": "You cannot add yourself"}
    # An address already on the list is still fine at the cap.
    for email in ("P7@example.com", "arjun@example.com"):
        assert client.post("/contacts", json={"email": email}, headers=riya).status_code == 202
    count = "SELECT count(*) FROM contacts WHERE owner_id = :r"
    assert db.execute(text(count), {"r": riya_user["id"]}).scalar_one() == 50

    pending = next(
        c
        for c in client.get("/contacts", headers=riya).json()["outgoing"]
        if c["email"] == "p1@example.com"
    )
    assert client.delete(f"/contacts/{pending['id']}", headers=riya).status_code == 204
    r = client.post("/contacts", json={"email": "one-more@example.com"}, headers=riya)
    assert r.status_code == 202


def test_the_cap_holds_against_a_concurrent_invite(client, db):
    """Another invite's insert is in flight (not yet committed) at 49: this one must wait for
    it and then be refused, not count 49 and make a 51st row. The other invite holds the
    owner's row as invite() does (it is the only code that adds contacts)."""
    riya_user, riya = signup(client, "riya@example.com")
    owner = {"r": riya_user["id"]}
    db.execute(
        text(
            "INSERT INTO contacts (owner_id, contact_email) "
            "SELECT :r, 'p' || n || '@example.com' FROM generate_series(1, 49) AS n"
        ),
        owner,
    )
    db.commit()
    db.execute(text("SELECT id FROM users WHERE id = :r FOR NO KEY UPDATE"), owner)
    db.execute(  # the 50th, left uncommitted
        text("INSERT INTO contacts (owner_id, contact_email) VALUES (:r, 'b@example.com')"),
        owner,
    )

    result: dict = {}
    worker = threading.Thread(
        target=lambda: result.update(
            r=client.post("/contacts", json={"email": "a@example.com"}, headers=riya)
        )
    )
    worker.start()
    time.sleep(0.5)
    blocked = worker.is_alive()
    db.commit()
    worker.join(timeout=10)

    assert blocked, "the invite should wait for the in-flight one"
    assert (result["r"].status_code, result["r"].json()) == (422, {"detail": CAP})
    count = "SELECT count(*) FROM contacts WHERE owner_id = :r"
    assert db.execute(text(count), owner).scalar_one() == 50


def test_two_people_inviting_each_other_at_once_both_get_through(client, db):
    """Arjun's invite to Riya is in flight: it holds his own row, and its notice to Riya
    references hers (the outbox's foreign key takes KEY SHARE on it). Riya's invite to Arjun
    must not wait on that reference, or the two wait on each other (a deadlock, one 500)."""
    riya_user, riya = signup(client, "riya@example.com")
    arjun_user, _ = signup(client, "arjun@example.com")
    db.execute(
        text("SELECT id FROM users WHERE id = :a FOR NO KEY UPDATE"), {"a": arjun_user["id"]}
    )
    db.execute(text("SELECT id FROM users WHERE id = :r FOR KEY SHARE"), {"r": riya_user["id"]})

    result: dict = {}
    worker = threading.Thread(
        target=lambda: result.update(
            r=client.post("/contacts", json={"email": "arjun@example.com"}, headers=riya)
        )
    )
    worker.start()
    worker.join(timeout=5)
    blocked = worker.is_alive()
    db.rollback()
    worker.join(timeout=10)

    assert not blocked, "Riya's invite waited on Arjun's invite in flight"
    assert result["r"].status_code == 202


def test_invites_are_rate_limited(client):
    _, riya = signup(client, "riya@example.com")
    for i in range(20):
        client.post("/contacts", json={"email": f"p{i}@example.com"}, headers=riya)
    r = client.post("/contacts", json={"email": "one-more@example.com"}, headers=riya)
    assert r.status_code == 429


def test_contacts_require_authentication(client):
    assert client.get("/contacts").status_code == 401
    assert client.post("/contacts", json={"email": "a@example.com"}).status_code == 401


# ---------- notices (spec 4.6) ----------

ARJUN_PHONE = "ExponentPushToken[arjunPhone0001]"
RIYA_PHONE = "ExponentPushToken[riyaPhone00001]"


def notices(db) -> list[tuple[str, str, str]]:
    return [(r.key, r.kind, r.mode) for r in rows(db)]


def test_an_invite_tells_an_invitee_with_the_app_once(client, db, push, mailer):
    """N1, pushed. A repeat invite, or a new one after a decline, within 7 days sends nothing."""
    _, riya = signup(client, "riya@example.com", "Riya Sharma")
    _, arjun = signup(client, "arjun@example.com", "Arjun Mehta")
    token(client, arjun, ARJUN_PHONE)

    invite = client.post("/contacts", json={"email": "arjun@example.com"}, headers=riya).json()
    [m] = sent_to(push, ARJUN_PHONE)
    assert m.title == "Share contact invite: Riya Sharma"
    assert m.body == (
        "They want to be able to share their location with you. "
        "Open Share contacts in Lumiback to answer."
    )
    assert (m.url, m.channel, m.tag, m.ttl) == (
        "/profile/contacts",
        "share-status",
        f"contact-invite:{invite['id']}",
        24 * 3600,
    )
    assert mail_to(mailer, "arjun@example.com") == []

    client.post("/contacts", json={"email": "arjun@example.com"}, headers=riya)  # repeat
    assert client.delete(f"/contacts/{invite['id']}", headers=arjun).status_code == 204  # decline
    again = client.post("/contacts", json={"email": "arjun@example.com"}, headers=riya)
    assert again.status_code == 202 and again.json()["id"] != invite["id"]
    assert len(sent_to(push, ARJUN_PHONE)) == 1
    assert len(rows(db)) == 1


def test_invite_emails_count_against_the_notice_cap(client, db, push, mailer):
    """Invites are sent right after the request (Outbox.send_now): those emails are notices,
    within the app's daily notice cap (audit run-25 NV)."""
    client.app.state.notice_budget = outbox.NoticeBudget(client.app.state.limiter, 1)
    _, riya = signup(client, "riya@example.com", "Riya Sharma")
    signup(client, "sam@example.com", "Sam")
    signup(client, "tom@example.com", "Tom")
    for email in ("sam@example.com", "tom@example.com"):
        assert client.post("/contacts", json={"email": email}, headers=riya).status_code == 202
    emailed = mail_to(mailer, "sam@example.com") + mail_to(mailer, "tom@example.com")
    assert len(emailed) == 1
    dropped = db.execute(
        text("SELECT count(*) FROM alert_outbox WHERE last_error = :e"),
        {"e": outbox.OVER_NOTICE_BUDGET},
    ).scalar_one()
    assert dropped == 1


def test_an_invitee_without_the_app_is_emailed(client, push, mailer):
    _, riya = signup(client, "riya@example.com", "Riya Sharma")
    signup(client, "sam@example.com", "Sam")
    client.post("/contacts", json={"email": "sam@example.com"}, headers=riya)
    [mail] = mail_to(mailer, "sam@example.com")
    assert mail.subject == "Lumiback: Riya Sharma invited you as a share contact"
    assert "Riya Sharma invited you as a share contact" in mail.body
    assert (
        "If you accept, Riya Sharma can pick you when they share their live location. "
        "Accepting does not share your location with them."
    ) in mail.body
    web = client.app.state.settings.web_url
    assert f"Open share contacts: {web}/share/contacts" in mail.body
    assert "because Riya Sharma entered your email address in Lumiback." in mail.body
    assert "—" not in mail.body


def test_the_owner_is_told_when_an_invite_is_accepted(client, db, push, mailer):
    """N2: a push to the owner only (no email), once."""
    _, riya = signup(client, "riya@example.com", "Riya")
    _, arjun = signup(client, "arjun@example.com", "Arjun Mehta")
    token(client, riya, RIYA_PHONE)
    invite = client.post("/contacts", json={"email": "arjun@example.com"}, headers=riya).json()
    assert client.post(f"/contacts/{invite['id']}/accept", headers=arjun).status_code == 200

    [m] = sent_to(push, RIYA_PHONE)
    assert m.title == "Arjun Mehta accepted your invite"
    assert m.body == "You can now pick them when you share your location."
    assert (m.url, m.channel, m.tag, m.ttl) == (
        "/live",
        "share-status",
        f"contact-accepted:{invite['id']}",
        24 * 3600,
    )
    assert (f"contact-accepted:{invite['id']}", "contact_accepted", "push") in notices(db)
    assert mail_to(mailer, "riya@example.com") == []


def test_an_owner_without_the_app_is_not_emailed_an_acceptance(client, db, push, mailer):
    _, riya = signup(client, "riya@example.com", "Riya")
    _, arjun = signup(client, "arjun@example.com", "Arjun")
    befriend(client, riya, "arjun@example.com", arjun)
    assert "contact_accepted" in [kind for _, kind, _ in notices(db)]
    assert mail_to(mailer, "riya@example.com") == []


def test_accepting_a_duplicate_invite_tells_the_owner_nothing_new(client, db, push):
    _, riya = signup(client, "riya@example.com", "Riya")
    _, arjun = signup(client, "arjun@example.com", "Arjun")
    token(client, riya, RIYA_PHONE)
    first = client.post("/contacts", json={"email": "arjun@example.com"}, headers=riya).json()
    second = client.post("/contacts", json={"email": "arjun.m@example.com"}, headers=riya).json()
    client.post(f"/contacts/{first['id']}/accept", headers=arjun)
    db.execute(text("UPDATE users SET email = 'arjun.m@example.com' WHERE name = 'Arjun'"))
    db.commit()
    assert client.post(f"/contacts/{second['id']}/accept", headers=arjun).status_code == 200
    assert len(sent_to(push, RIYA_PHONE)) == 1
    assert [kind for _, kind, _ in notices(db)].count("contact_accepted") == 1
