"""Pairing a gate tablet with a short code instead of an admin session or a messenger link.

An admin makes a pairing code on Admin, Gates. Someone at the gate types it on /kiosk, and the
tablet gets the gate's kiosk token. The code works once, for a few minutes, is kept only as a
keyed hash, and is never written to a log. Pairing replaces the gate's kiosk token, like a new
kiosk link.
"""

import hashlib
import hmac
import logging

import pytest
from sqlalchemy import text

from app.api import gates as gates_api
from app.jobs.expiry import sweep
from app.security.gate_codes import ALPHABET, PAIRING_LENGTH, PAIRING_TTL
from app.security.rate_limit import Limit
from tests.conftest import FAKE_SECRET
from tests.helpers import create_gate, from_ip, make_admin, signup

WRONG = "That code didn't work. Make a new one on Admin, Gates, and try again."


@pytest.fixture
def admin(client, db):
    _, headers = signup(client, "admin@example.com", "Asha Admin")
    make_admin(db, "admin@example.com")
    return headers


@pytest.fixture
def gate(client, admin):
    return create_gate(client, admin)


def make_code(client, admin, gate) -> dict:
    r = client.post(f"/admin/gates/{gate['gate']['id']}/pairing-code", headers=admin)
    assert r.status_code == 201, r.text
    return r.json()


def pair(client, code: str, **headers):
    return client.post("/kiosk/pair", json={"code": code}, headers=headers)


def poll(client, token: str):
    return client.get("/kiosk/qr", headers={"X-Kiosk-Token": token})


def audit(db) -> list[tuple]:
    return [
        tuple(r)
        for r in db.execute(
            text(
                "SELECT a.action, a.target, u.email FROM admin_audit a "
                "JOIN users u ON u.id = a.actor_id ORDER BY a.id"
            )
        )
    ]


def test_a_code_pairs_the_tablet_and_replaces_the_old_kiosk_link(client, admin, gate):
    made = make_code(client, admin, gate)
    assert made["code"][4] == "-" and len(made["code"]) == 9  # shown as XXXX-XXXX
    assert made["expires_at"]
    assert made["gate_name"] == "Main Gate"

    r = pair(client, made["code"])
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["gate_name"] == "Main Gate"
    assert len(body["kiosk_token"]) > 30
    assert poll(client, body["kiosk_token"]).status_code == 200
    assert poll(client, gate["kiosk_token"]).status_code == 401  # the old link stops working


def test_typing_is_forgiving_of_case_spaces_and_look_alikes(client, admin, gate):
    code = make_code(client, admin, gate)["code"]
    typed = code.replace("-", " ").lower().replace("0", "o").replace("1", "l")
    assert pair(client, typed).status_code == 200


def test_a_code_works_once(client, admin, gate):
    code = make_code(client, admin, gate)["code"]
    assert pair(client, code).status_code == 200
    again = pair(client, code)
    assert again.status_code == 400
    assert again.json()["detail"] == WRONG


def test_an_expired_code_is_refused(client, db, admin, gate):
    code = make_code(client, admin, gate)["code"]
    db.execute(
        text(
            "UPDATE kiosk_pairings SET created_at = now() - interval '10 minutes', "
            "expires_at = now() - interval '1 second'"
        )
    )
    db.commit()
    r = pair(client, code)
    assert r.status_code == 400
    assert r.json()["detail"] == WRONG
    assert poll(client, gate["kiosk_token"]).status_code == 200  # nothing changed


def test_codes_last_minutes_not_hours():
    assert 60 <= PAIRING_TTL.total_seconds() <= 15 * 60


@pytest.mark.parametrize("typed", ["ZZZZ-ZZZZ", "short", "", "ABCD-EFGH-JKMN", "ABCD-EFG!"])
def test_wrong_or_malformed_codes_are_refused_alike(client, admin, gate, typed):
    make_code(client, admin, gate)
    r = pair(client, typed)
    assert r.status_code == 400
    assert r.json()["detail"] == WRONG
    assert poll(client, gate["kiosk_token"]).status_code == 200


def test_a_new_code_replaces_the_gates_earlier_one(client, admin, gate):
    first = make_code(client, admin, gate)["code"]
    second = make_code(client, admin, gate)["code"]
    assert pair(client, first).status_code == 400
    assert pair(client, second).status_code == 200


def test_each_gate_has_its_own_code(client, admin, gate):
    other = create_gate(client, admin, name="South Gate", lat=30.2669, lng=77.9961)
    mine = make_code(client, admin, gate)["code"]
    theirs = make_code(client, admin, other)["code"]
    assert pair(client, theirs).json()["gate_name"] == "South Gate"
    assert pair(client, mine).json()["gate_name"] == "Main Gate"


def test_only_admins_make_codes(client, db, gate):
    path = f"/admin/gates/{gate['gate']['id']}/pairing-code"
    assert client.post(path).status_code == 401
    _, student = signup(client, "riya@example.com", "Riya")
    assert client.post(path, headers=student).status_code == 403
    _, warden = signup(client, "warden@example.com", "Wanda Warden")
    db.execute(text("UPDATE users SET role = 'warden' WHERE email = 'warden@example.com'"))
    db.commit()
    assert client.post(path, headers=warden).status_code == 403
    assert db.execute(text("SELECT count(*) FROM kiosk_pairings")).scalar_one() == 0


def test_a_missing_gate_gets_no_code(client, admin):
    r = client.post("/admin/gates/00000000-0000-4000-8000-000000000000/pairing-code", headers=admin)
    assert r.status_code == 404


def test_only_a_keyed_hash_is_kept(client, db, admin, gate):
    """A database leak alone can't test guesses: the hash needs CODE_PEPPER too."""
    code = make_code(client, admin, gate)["code"]
    [stored] = db.execute(text("SELECT code_hash FROM kiosk_pairings")).scalars()
    plain = code.replace("-", "").encode()
    assert plain not in bytes(stored)
    pepper = FAKE_SECRET[::-1].encode()  # the test settings' code_pepper
    assert bytes(stored) == hmac.new(pepper, b"kiosk-pair:" + plain, hashlib.sha256).digest()
    assert bytes(stored) != hashlib.sha256(plain).digest()
    assert bytes(stored) != hashlib.sha256(b"kiosk-pair:" + plain).digest()


@pytest.mark.parametrize(
    "change",
    [
        "role = 'warden'",
        "role = 'student'",
        "deactivated_at = now()",
    ],
)
def test_a_code_stops_working_when_its_admin_loses_admin_powers(client, db, admin, gate, change):
    code = make_code(client, admin, gate)["code"]
    db.execute(text(f"UPDATE users SET {change} WHERE email = 'admin@example.com'"))
    db.commit()
    r = pair(client, code)
    assert r.status_code == 400
    assert r.json()["detail"] == WRONG
    assert poll(client, gate["kiosk_token"]).status_code == 200  # the gate's link still works
    assert db.execute(text("SELECT count(*) FROM kiosk_pairings")).scalar_one() == 0
    assert ("gate:kiosk-token", "Main Gate (paired with a code)", "admin@example.com") not in (
        audit(db)
    )


def test_a_code_made_by_a_developer_works(client, db, admin, gate):
    code = make_code(client, admin, gate)["code"]
    db.execute(text("UPDATE users SET role = 'developer' WHERE email = 'admin@example.com'"))
    db.commit()
    assert pair(client, code).status_code == 200


def test_making_and_using_a_code_is_in_the_audit_log(client, db, admin, gate):
    code = make_code(client, admin, gate)["code"]
    pair(client, code)
    assert audit(db)[-2:] == [
        ("gate:pairing-code", "Main Gate", "admin@example.com"),
        ("gate:kiosk-token", "Main Gate (paired with a code)", "admin@example.com"),
    ]
    assert code not in str(audit(db))


def test_codes_are_never_logged(client, admin, gate, caplog):
    caplog.set_level(logging.DEBUG)
    code = make_code(client, admin, gate)["code"]
    pair(client, "ZZZZ-ZZZZ")
    pair(client, code)
    plain = code.replace("-", "")
    assert code not in caplog.text
    assert plain not in caplog.text


def test_tries_from_one_address_are_limited(client, admin, gate):
    code = make_code(client, admin, gate)["code"]
    tablet = from_ip(client, "203.0.113.7")
    for _ in range(gates_api.PAIR_TRIES_PER_IP.max_hits):
        assert pair(client, "ZZZZ-ZZZZ", **tablet).status_code == 400
    refused = pair(client, code, **tablet)
    assert refused.status_code == 429
    assert refused.headers["Retry-After"]
    # Another address still pairs, and the right code was not used up by the refusal.
    assert pair(client, code, **from_ip(client, "198.51.100.9")).status_code == 200


def test_tries_from_everywhere_together_are_limited(client, admin, gate, monkeypatch):
    monkeypatch.setattr(gates_api, "PAIR_TRIES_ALL", Limit(max_hits=3, window_seconds=3600))
    code = make_code(client, admin, gate)["code"]
    for n in range(3):
        assert pair(client, "ZZZZ-ZZZZ", **from_ip(client, f"203.0.113.{n}")).status_code == 400
    assert pair(client, code, **from_ip(client, "198.51.100.9")).status_code == 429


def test_the_limit_for_everywhere_is_a_backstop_not_an_easy_lockout():
    """A handful of addresses must not be able to block every admin's pairing for an hour, and
    even the whole budget spent guessing must leave a live code practically safe."""
    per_ip, everywhere = gates_api.PAIR_TRIES_PER_IP, gates_api.PAIR_TRIES_ALL
    per_ip_an_hour = per_ip.max_hits * 3600 / per_ip.window_seconds
    an_hour_of_everywhere = everywhere.max_hits * 3600 / everywhere.window_seconds
    assert an_hour_of_everywhere / per_ip_an_hour >= 50  # addresses it takes to use it all up
    # Guesses during one code's life, against a campus with many live codes at once.
    guesses = an_hour_of_everywhere * PAIRING_TTL.total_seconds() / 3600
    live_codes = 50
    assert guesses * live_codes / len(ALPHABET) ** PAIRING_LENGTH < 1e-6


def test_removing_the_gate_removes_its_code(client, db, admin, gate):
    make_code(client, admin, gate)
    assert client.delete(f"/admin/gates/{gate['gate']['id']}", headers=admin).status_code == 204
    assert db.execute(text("SELECT count(*) FROM kiosk_pairings")).scalar_one() == 0


def test_the_sweep_deletes_expired_codes(client, db, admin, gate):
    make_code(client, admin, gate)
    other = create_gate(client, admin, name="South Gate", lat=30.2669, lng=77.9961)
    make_code(client, admin, other)
    db.execute(
        text(
            "UPDATE kiosk_pairings SET created_at = now() - interval '10 minutes', "
            "expires_at = now() - interval '1 second' WHERE gate_id = :g"
        ),
        {"g": gate["gate"]["id"]},
    )
    db.commit()
    client.portal.call(sweep, client.app.state.sessionmaker, client.app.state.hub)
    [left] = db.execute(text("SELECT gate_id::text FROM kiosk_pairings")).scalars()
    assert left == other["gate"]["id"]
