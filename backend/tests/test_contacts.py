"""Contacts: owner-initiated, invitee-accepted, removable from either side, no enumeration."""

import pytest
from sqlalchemy import text

from tests.helpers import befriend, register, signup


def _strip_volatile(contact: dict) -> dict:
    return {k: v for k, v in contact.items() if k not in {"id", "created_at", "email"}}


def test_invite_looks_identical_for_existing_and_unknown_accounts(client):
    """A12: inviting reveals nothing about whether the email is registered."""
    _, riya = signup(client, "riya@example.com")
    register(client, "arjun@example.com")

    existing = client.post("/contacts", json={"email": "arjun@example.com"}, headers=riya)
    unknown = client.post("/contacts", json={"email": "nobody@example.com"}, headers=riya)
    assert existing.status_code == unknown.status_code == 202
    assert _strip_volatile(existing.json()) == _strip_volatile(unknown.json())
    assert existing.json()["person"] is None

    listed = client.get("/contacts", headers=riya).json()["outgoing"]
    assert [_strip_volatile(c) for c in listed] == [_strip_volatile(unknown.json())] * 2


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


def test_invites_are_rate_limited(client):
    _, riya = signup(client, "riya@example.com")
    for i in range(20):
        client.post("/contacts", json={"email": f"p{i}@example.com"}, headers=riya)
    r = client.post("/contacts", json={"email": "one-more@example.com"}, headers=riya)
    assert r.status_code == 429


def test_contacts_require_authentication(client):
    assert client.get("/contacts").status_code == 401
    assert client.post("/contacts", json={"email": "a@example.com"}).status_code == 401
