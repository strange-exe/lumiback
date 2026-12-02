"""University-only sign-up: nothing becomes an account until the emailed code is entered."""

import hashlib
import hmac
from datetime import UTC, datetime

from sqlalchemy import text

from app.jobs.expiry import sweep
from app.services import verification
from tests.conftest import FAKE_SECRET
from tests.helpers import PASSWORD, last_code, register, signup

PEPPER = FAKE_SECRET[::-1]
EMAIL = "riya@geu.ac.in"
OTHER = "squatter-pass-2029"  # someone else's password for Riya's address
INVALID = {"detail": "Invalid or expired code"}
MISMATCH = "That password doesn't match this sign-up. Check it, or sign up again to get a new code."
RESTART = (
    "This email was signed up again with a different password, so this code can't finish the "
    "sign-up. Sign up again to get a new code."
)


def _register(client, email=EMAIL, password=PASSWORD, name="Riya"):
    return client.post("/auth/register", json={"name": name, "email": email, "password": password})


def _verify(client, email, code, password=None):
    body = {"email": email, "code": code}
    if password is not None:
        body["password"] = password
    return client.post("/auth/verify-email", json=body)


def _login(client, password, email=EMAIL) -> int:
    return client.post("/auth/login", json={"email": email, "password": password}).status_code


def _pending(db, email=EMAIL):
    """(attempts, name) of the pending sign-up, or None."""
    row = db.execute(
        text("SELECT attempts, name FROM pending_registrations WHERE email = :e"), {"e": email}
    ).one_or_none()
    db.commit()
    return None if row is None else tuple(row)


def _wrong(code: str) -> str:
    return f"{(int(code) + 1) % 10**6:06d}"


def _users(db) -> int:
    return db.execute(text("SELECT count(*) FROM users")).scalar_one()


def test_only_allowed_domains_can_register(client):
    r = _register(client, "riya@gmail.com")
    assert r.status_code == 422
    assert "@geu.ac.in" in r.text
    # Look-alike domains are not the university's domain.
    assert _register(client, "riya@geu.ac.in.evil.com").status_code == 422
    assert _register(client, "riya@notgeu.ac.in").status_code == 422


def test_university_addresses_with_a_plus_tag_cannot_register(client):
    """riya+1@geu.ac.in delivers to riya@geu.ac.in: one inbox gets one account (owner,
    2026-12-02). Refused before any limit or email, and nothing is sent."""
    for email in ("riya+1@geu.ac.in", "Riya+x@GEU.AC.IN"):
        r = _register(client, email)
        assert r.status_code == 422, email
        assert r.json()["detail"] == "Use your university address without a + tag."
    assert client.app.state.mailer.outbox == []
    assert _register(client).status_code == 202  # the plain address still works


def test_listed_test_address_and_its_aliases_can_register(client):
    for email in ("tester@gmail.com", "tester+second@gmail.com"):
        r = _register(client, email)
        assert r.status_code == 202, r.text
        assert _verify(client, email, last_code(client, email)).status_code == 200
    # The rest of gmail.com stays closed.
    assert _register(client, "someone@gmail.com").status_code == 422


def test_no_account_exists_until_the_code_is_entered(client, db):
    r = _register(client)
    assert r.status_code == 202
    assert r.json() == {"email": EMAIL, "code_expires_in_minutes": 15}
    assert "id" not in r.json()  # there is no user to identify yet
    assert [m.to for m in client.app.state.mailer.outbox] == [EMAIL]
    assert _users(db) == 0

    login = client.post("/auth/login", json={"email": EMAIL, "password": PASSWORD})
    assert login.status_code == 401  # nothing to sign in to yet

    verified = _verify(client, EMAIL, last_code(client, EMAIL))
    assert verified.status_code == 200
    assert verified.json()["email_verified"] is True
    assert _users(db) == 1
    assert db.execute(text("SELECT count(*) FROM pending_registrations")).scalar_one() == 0
    login = client.post("/auth/login", json={"email": EMAIL, "password": PASSWORD})
    assert login.status_code == 200


def test_pending_signup_keeps_only_hashes(client, db):
    _register(client)
    code = last_code(client, EMAIL)
    row = db.execute(
        text("SELECT password_hash, code_hash FROM pending_registrations WHERE email = :e"),
        {"e": EMAIL},
    ).one()
    assert row.password_hash.startswith("$argon2id$") and PASSWORD not in row.password_hash
    expected = hmac.new(PEPPER.encode(), f"{EMAIL}:{code}".encode(), hashlib.sha256).digest()
    assert row.code_hash == expected


def test_registering_again_replaces_a_pending_signup(client):
    """Someone who doesn't own the inbox can't lock the address: the owner just signs up again."""
    _register(client, password=OTHER, name="Not Riya")
    _register(client, name="Riya Sharma")
    r = _verify(client, EMAIL, last_code(client, EMAIL), PASSWORD)
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "Riya Sharma"
    assert _login(client, PASSWORD) == 200
    assert _login(client, OTHER) == 401


def test_an_old_app_finishes_a_squatted_sign_up_by_signing_up_again(client, db):
    """An app from before verify sent the password (build 5, or build 6 before its update) sends
    only the code. The address was squatted first, so this sign-up held two passwords: the code
    alone can't finish it, the sign-up is dropped, and signing up again starts a clean one."""
    _register(client, password=OTHER, name="Not Riya")
    _register(client, name="Riya Sharma")
    r = _verify(client, EMAIL, last_code(client, EMAIL))
    assert r.status_code == 409, r.text
    assert r.json()["detail"] == {"code": "signup_restart", "message": RESTART}
    assert _pending(db) is None
    assert _register(client, name="Riya Sharma").status_code == 202
    r = _verify(client, EMAIL, last_code(client, EMAIL))
    assert r.status_code == 200, r.text
    assert _login(client, PASSWORD) == 200


# ---------- a pending sign-up can't be taken over (audit run-17) ----------


def test_a_sign_up_registered_again_with_another_password_cant_finish_on_the_code_alone(client, db):
    """The takeover: while Riya's sign-up waits for its code, someone registers her address
    again with their own password. Riya gets the new code and enters it; the account must not
    be created with the other person's password."""
    _register(client)
    _register(client, password=OTHER, name="Not Riya")
    r = _verify(client, EMAIL, last_code(client, EMAIL))
    assert r.status_code == 409, r.text
    assert r.json()["detail"] == {"code": "signup_restart", "message": RESTART}
    assert _users(db) == 0
    assert _pending(db) is None  # signing up again starts a clean one
    assert _login(client, OTHER) == 401


def test_the_newest_password_doesnt_take_the_account_from_someone_who_sends_their_own(client, db):
    _register(client)
    _register(client, password=OTHER, name="Not Riya")
    r = _verify(client, EMAIL, last_code(client, EMAIL), PASSWORD)
    assert r.status_code == 400, r.text
    assert r.json()["detail"] == {"code": "signup_password_mismatch", "message": MISMATCH}
    assert _users(db) == 0
    assert _pending(db) == (1, "Not Riya")  # counted like a wrong code
    assert _login(client, OTHER) == 401


def test_the_right_password_creates_the_account(client, db):
    _register(client)
    r = _verify(client, EMAIL, last_code(client, EMAIL), PASSWORD)
    assert r.status_code == 200, r.text
    assert r.json()["email_verified"] is True
    assert _pending(db) is None
    assert _login(client, PASSWORD) == 200


def test_signing_up_again_with_your_own_password_wins(client):
    _register(client)
    _register(client, password=OTHER, name="Not Riya")
    _register(client)
    r = _verify(client, EMAIL, last_code(client, EMAIL), PASSWORD)
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "Riya"
    assert _login(client, PASSWORD) == 200
    assert _login(client, OTHER) == 401


def test_a_wrong_password_uses_up_the_code_like_wrong_codes_do(client, db):
    _register(client)
    code = last_code(client, EMAIL)
    for i in range(5):
        r = _verify(client, EMAIL, code, OTHER)
        assert r.status_code == 400, i
        assert r.json()["detail"]["code"] == "signup_password_mismatch"
    r = _verify(client, EMAIL, code, PASSWORD)
    assert r.status_code == 400  # the code is dead, even with the right password now
    assert r.json()["detail"] == "Invalid or expired code"
    assert _users(db) == 0


def test_a_wrong_code_with_a_password_says_only_invalid_code(client, monkeypatch):
    """Same answer, and the same work: the password is checked (Argon2) whether or not the
    code is right and whether or not there is a sign-up, so timing says nothing either."""
    checked = []
    real = verification.verify_password_async

    async def counted(*args):
        checked.append(args[0] is not None)
        return await real(*args)

    monkeypatch.setattr(verification, "verify_password_async", counted)
    _register(client)
    checked.clear()  # register's own check (test_registering_takes_the_same_work_...)
    code = last_code(client, EMAIL)
    plain = _verify(client, EMAIL, _wrong(code))
    for password in (PASSWORD, OTHER):
        r = _verify(client, EMAIL, _wrong(code), password)
        assert (r.status_code, r.json()) == (plain.status_code, plain.json()) == (400, INVALID)
    nobody = _verify(client, "nobody@geu.ac.in", code, PASSWORD)
    assert (nobody.status_code, nobody.json()) == (400, INVALID)
    assert checked == [True, True, False]  # the last against the dummy hash


def test_a_sign_up_holding_two_passwords_answers_a_wrong_code_like_any_other(client, db):
    """Only the right code learns that the sign-up was registered again."""
    _register(client)
    _register(client, password=OTHER, name="Not Riya")
    code = last_code(client, EMAIL)
    for password in (None, PASSWORD):
        r = _verify(client, EMAIL, _wrong(code), password)
        assert (r.status_code, r.json()) == (400, INVALID)
    assert _pending(db) == (2, "Not Riya")


def test_registering_again_with_the_same_password_still_verifies_on_the_code_alone(client):
    """An old app's student who taps Create account twice must not be turned away."""
    _register(client)
    _register(client, name="Riya Sharma")
    r = _verify(client, EMAIL, last_code(client, EMAIL))
    assert r.status_code == 200, r.text
    assert _login(client, PASSWORD) == 200


def test_the_same_password_again_doesnt_clear_the_mark(client):
    """Otherwise registering the other password twice would make it look like the only one."""
    _register(client)
    _register(client, password=OTHER, name="Not Riya")
    _register(client, password=OTHER, name="Not Riya")
    r = _verify(client, EMAIL, last_code(client, EMAIL))
    assert r.status_code == 409, r.text


def _expire(db):
    db.execute(
        text(
            "UPDATE pending_registrations SET created_at = now() - interval '1 hour', "
            "expires_at = now() - interval '1 second'"
        )
    )
    db.commit()


def test_a_sign_up_that_expired_is_still_marked_when_registered_with_another_password(client, db):
    """Riya's code lapsed (it sat in Junk) and the sweep hasn't run yet. Someone registers her
    address with their own password; the new code reaches Riya, still on an old app's verify
    screen. The code alone must not create the account with the other person's password."""
    _register(client)
    _expire(db)
    _register(client, password=OTHER, name="Not Riya")
    r = _verify(client, EMAIL, last_code(client, EMAIL))
    assert r.status_code == 409, r.text
    assert _users(db) == 0
    assert _login(client, OTHER) == 401


def test_an_expired_sign_up_keeps_its_mark(client, db):
    """Registering again after it lapsed doesn't make a marked sign-up look like it only ever
    had one password: someone else's password, registered again later, mustn't clear it."""
    _register(client)
    _register(client, password=OTHER, name="Not Riya")
    _expire(db)
    _register(client, password=OTHER, name="Not Riya")
    r = _verify(client, EMAIL, last_code(client, EMAIL))
    assert r.status_code == 409, r.text
    assert _users(db) == 0


def test_an_expired_sign_up_registered_again_with_the_same_password_verifies_on_the_code_alone(
    client, db
):
    _register(client)
    _expire(db)
    _register(client)
    r = _verify(client, EMAIL, last_code(client, EMAIL))
    assert r.status_code == 200, r.text
    assert _login(client, PASSWORD) == 200


def test_registering_takes_the_same_work_whether_or_not_a_sign_up_is_waiting(client, monkeypatch):
    """One hash and one password check each time (the check on a dummy hash when nobody is
    signing up with the address), so register's timing doesn't say someone is."""
    checked = []
    real = verification.verify_password_async

    async def counted(*args):
        checked.append(args[0] is not None)
        return await real(*args)

    monkeypatch.setattr(verification, "verify_password_async", counted)
    assert _register(client).status_code == 202
    assert _register(client, password=OTHER).status_code == 202
    assert checked == [False, True]


def test_a_new_code_keeps_the_sign_ups_password_and_its_mark(client, db):
    _register(client)
    _register(client, password=OTHER, name="Not Riya")
    assert client.post("/auth/resend-verification", json={"email": EMAIL}).status_code == 202
    code = last_code(client, EMAIL)
    r = _verify(client, EMAIL, code, PASSWORD)
    assert r.json()["detail"]["code"] == "signup_password_mismatch"
    r = _verify(client, EMAIL, code)
    assert r.status_code == 409, r.text
    assert _users(db) == 0


def test_the_verify_password_is_bounded_and_never_empty(client):
    _register(client)
    code = last_code(client, EMAIL)
    for bad in ("", "x" * 129):
        assert _verify(client, EMAIL, code, bad).status_code == 422
    longest = _verify(client, EMAIL, _wrong(code), "x" * 128)
    assert (longest.status_code, longest.json()) == (400, INVALID)
    spaced = _verify(client, EMAIL, code, f" {PASSWORD} ")  # never stripped
    assert spaced.json()["detail"]["code"] == "signup_password_mismatch"


def test_a_verified_email_cannot_be_registered_again(client):
    register(client, EMAIL)
    assert _register(client).status_code == 409


def test_code_is_burned_after_five_wrong_attempts(client):
    _register(client)
    code = last_code(client, EMAIL)
    for _ in range(5):
        assert _verify(client, EMAIL, _wrong(code)).status_code == 400
    assert _verify(client, EMAIL, code).status_code == 400  # even the right one

    client.post("/auth/resend-verification", json={"email": EMAIL})
    assert _verify(client, EMAIL, last_code(client, EMAIL)).status_code == 200


def test_expired_code_rejected(client, db):
    _register(client)
    code = last_code(client, EMAIL)
    db.execute(
        text(
            "UPDATE pending_registrations SET created_at = now() - interval '1 hour', "
            "expires_at = now() - interval '1 second'"
        )
    )
    db.commit()
    assert _verify(client, EMAIL, code).status_code == 400


def test_a_new_code_replaces_the_old_one(client):
    _register(client)
    old = last_code(client, EMAIL)
    client.post("/auth/resend-verification", json={"email": EMAIL})
    new = last_code(client, EMAIL)
    if old != new:  # 1-in-a-million chance they collide
        assert _verify(client, EMAIL, old).status_code == 400
    assert _verify(client, EMAIL, new).status_code == 200


def test_unknown_email_fails_exactly_like_a_wrong_code(client):
    _register(client)
    code = last_code(client, EMAIL)
    unknown = _verify(client, "nobody@geu.ac.in", code)
    wrong = _verify(client, EMAIL, _wrong(code))
    assert unknown.status_code == wrong.status_code == 400
    assert unknown.json() == wrong.json()


def test_a_guessed_code_never_reveals_an_existing_account(client):
    """Regression: verify-email used to return a verified user's profile for any code."""
    register(client, EMAIL, "Riya Sharma")
    r = _verify(client, EMAIL, "123456")
    assert r.status_code == 400
    assert "Riya" not in r.text


def test_resend_never_reveals_whether_an_account_exists(client):
    register(client, "verified@geu.ac.in")  # already an account
    _register(client)  # pending sign-up
    sent_before = len(client.app.state.mailer.outbox)
    for email in ("nobody@geu.ac.in", "verified@geu.ac.in", EMAIL):
        r = client.post("/auth/resend-verification", json={"email": email})
        assert r.status_code == 202, email
    sent = client.app.state.mailer.outbox[sent_before:]
    assert [m.to for m in sent] == [EMAIL]  # only the pending sign-up got mail


def test_resend_is_rate_limited_per_email(client):
    _register(client)
    for _ in range(3):
        client.post("/auth/resend-verification", json={"email": EMAIL})
    r = client.post("/auth/resend-verification", json={"email": EMAIL})
    assert r.status_code == 429


def test_verify_failures_are_rate_limited_per_ip(client):
    for i in range(4):
        _register(client, f"s{i}@geu.ac.in")
    # 200 an hour per IP (app.api.auth.VERIFY_FAILURES_PER_IP), sized for a campus NAT; each
    # code's own 5 tries are what stop guessing it (test_campus_limits.py).
    attempts = [_verify(client, f"s{i % 4}@geu.ac.in", "000000") for i in range(201)]
    assert {a.status_code for a in attempts[:-1]} == {400}
    assert attempts[-1].status_code == 429


def test_codes_must_be_six_digits(client):
    for bad in ("12345", "1234567", "12a456", "      "):
        assert _verify(client, EMAIL, bad).status_code == 422


def test_expired_signups_are_swept_away(client, db):
    _register(client, "old@geu.ac.in")
    _register(client)
    db.execute(
        text(
            "UPDATE pending_registrations SET created_at = now() - interval '1 hour', "
            "expires_at = now() - interval '1 minute' WHERE email = 'old@geu.ac.in'"
        )
    )
    db.commit()
    result = client.portal.call(sweep, client.app.state.sessionmaker, client.app.state.hub)
    assert result.deleted_pending_signups == 1
    left = db.execute(text("SELECT email FROM pending_registrations")).scalars().all()
    assert left == [EMAIL]


def test_email_failure_is_reported_not_hidden(client):
    class Down:
        async def send(self, email):
            raise ConnectionError("smtp port blocked")

    client.app.state.mailer = Down()
    r = _register(client)
    assert r.status_code == 503
    assert "try again" in r.json()["detail"]
    r = client.post("/auth/resend-verification", json={"email": EMAIL})
    assert r.status_code == 503


def test_contacts_must_be_university_addresses(client):
    _, riya = signup(client, EMAIL)
    r = client.post("/contacts", json={"email": "mom@gmail.com"}, headers=riya)
    assert r.status_code == 422
    assert (
        client.post("/contacts", json={"email": "arjun@geu.ac.in"}, headers=riya).status_code == 202
    )


def test_a_right_code_for_an_address_taken_meanwhile_fails_cleanly(client, db):
    """The address went to an existing account while the sign-up waited for its code (an admin
    changed someone's email, or an import). The code then fails like any other, never a 500."""
    r = client.post(
        "/auth/register", json={"name": "Riya", "email": "x@geu.ac.in", "password": PASSWORD}
    )
    assert r.status_code == 202
    code = last_code(client, "x@geu.ac.in")
    db.execute(
        text(
            "INSERT INTO users (name, email, password_hash, email_verified_at) "
            "VALUES ('Someone', 'x@geu.ac.in', 'x', now())"
        )
    )
    db.commit()
    r = client.post("/auth/verify-email", json={"email": "x@geu.ac.in", "code": code})
    assert r.status_code == 400, r.text
    assert r.json()["detail"] == "Invalid or expired code"
    assert db.execute(text("SELECT name FROM users")).scalars().all() == ["Someone"]


def test_verified_at_is_set_when_the_account_is_created(client, db):
    register(client, EMAIL)
    verified_at = db.execute(text("SELECT email_verified_at FROM users")).scalar_one()
    assert abs((verified_at - datetime.now(UTC)).total_seconds()) < 60
