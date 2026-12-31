"""University-only sign-up: nothing becomes an account until the emailed code is entered."""

import hashlib
import hmac
from collections import Counter
from contextlib import contextmanager
from datetime import UTC, datetime

import pytest
from sqlalchemy import event, text

from app.api import auth
from app.jobs.expiry import sweep
from app.security.rate_limit import Limit
from app.services import verification
from tests.conftest import FAKE_SECRET
from tests.helpers import PASSWORD, from_ip, last_code, register, signup, too_many_message
from tests.test_campus_limits import _at_once

PEPPER = FAKE_SECRET[::-1]
EMAIL = "riya@geu.ac.in"
ANNA = "anna@geu.ac.in"
NOBODY = "nobody@geu.ac.in"  # no sign-up and no account
OTHER = "squatter-pass-2029"  # someone else's password for Riya's address
JUNK = "a-stranger-guessing-99"  # a password nobody signed up with
OWNER_TRIES = 3  # verification.OWNER_TRIES (owner decision D1, 2026-12-02)
INVALID = {"detail": "Invalid or expired code"}
MISMATCH = "That password doesn't match this sign-up. Check it, or sign up again to get a new code."
RESTART = (
    "This email was signed up again with a different password, so this code can't finish the "
    "sign-up. Sign up again to get a new code."
)


def _register(client, email=EMAIL, password=PASSWORD, name="Riya"):
    return client.post("/auth/register", json={"name": name, "email": email, "password": password})


def _verify(client, email, code, password=None, headers=None):
    body = {"email": email, "code": code}
    if password is not None:
        body["password"] = password
    return client.post("/auth/verify-email", json=body, headers=headers)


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
    # Counted like a wrong code: one of the code's 5 open tries, none of the sign-up's own.
    assert _pending(db) == (0, "Not Riya")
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


def test_a_wrong_password_uses_up_the_open_tries_but_not_the_password_holders(client, db):
    """A wrong password with the right code is answered as a mismatch and uses one of the code's
    5 open tries, like a wrong code. Once they are gone, the code alone no longer finishes the
    sign-up, but its own password still does (owner decision D4, 2026-12-02): whoever verifies
    still knows the password the account gets."""
    _register(client)
    code = last_code(client, EMAIL)
    for i in range(5):
        r = _verify(client, EMAIL, code, OTHER)
        assert r.status_code == 400, i
        assert r.json()["detail"]["code"] == "signup_password_mismatch"
    assert (_verify(client, EMAIL, code).json()) == INVALID
    assert _users(db) == 0
    r = _verify(client, EMAIL, code, PASSWORD)
    assert r.status_code == 200, r.text
    assert _login(client, PASSWORD) == 200


@pytest.fixture
def argon2_runs(monkeypatch) -> list[bool]:
    """Each Argon2 password check verification makes: True against a sign-up's hash, False
    against the dummy one. Register makes one too: clear the list after registering."""
    runs: list[bool] = []
    real = verification.verify_password_async

    async def counted(*args):
        runs.append(args[0] is not None)
        return await real(*args)

    monkeypatch.setattr(verification, "verify_password_async", counted)
    return runs


def test_a_wrong_code_with_a_password_says_only_invalid_code(client, argon2_runs):
    """Same answer, and no Argon2 run (audit run-18 NV2): a wrong code is refused before any
    password is checked, whether or not one was sent and whether or not there is a sign-up, so
    a stranger's wrong codes can't queue password checks ahead of everyone's sign-ins."""
    _register(client)
    argon2_runs.clear()  # register's own check (test_registering_takes_the_same_work_...)
    code = last_code(client, EMAIL)
    plain = _verify(client, EMAIL, _wrong(code))
    for password in (PASSWORD, OTHER):
        r = _verify(client, EMAIL, _wrong(code), password)
        assert (r.status_code, r.json()) == (plain.status_code, plain.json()) == (400, INVALID)
    nobody = _verify(client, NOBODY, code, PASSWORD)
    assert (nobody.status_code, nobody.json()) == (400, INVALID)
    assert argon2_runs == []


def test_a_right_code_with_a_password_runs_argon2_once(client, argon2_runs):
    _register(client)
    argon2_runs.clear()
    assert _verify(client, EMAIL, last_code(client, EMAIL), PASSWORD).status_code == 200
    assert argon2_runs == [True]


def test_a_sign_up_holding_two_passwords_answers_a_wrong_code_like_any_other(client, db):
    """Only the right code learns that the sign-up was registered again."""
    _register(client)
    _register(client, password=OTHER, name="Not Riya")
    code = last_code(client, EMAIL)
    for password in (None, PASSWORD):
        r = _verify(client, EMAIL, _wrong(code), password)
        assert (r.status_code, r.json()) == (400, INVALID)
    assert _pending(db) == (0, "Not Riya")  # open tries: counted per code, not on the sign-up


# ---------- a stranger can't use up a student's code (audit run-18 NV1 and NV2) ----------
#
# Each code has 5 open tries (verification.OPEN_TRIES): anyone may spend them, with or without a
# password, and a wrong one runs no Argon2. After them, only a request that sends the sign-up's
# own password can count against it (OWNER_TRIES more wrong codes), and each such request runs
# one Argon2 check, at most VERIFY_CONTESTED_PER_IP an hour per IP.


def _use_up_open_tries(client, email, code, headers=None):
    """Spends the code's 5 open tries on wrong codes, with no password."""
    for i in range(5):
        r = _verify(client, email, _wrong(code), headers=headers)
        assert (r.status_code, r.json()) == (400, INVALID), i


def test_a_stranger_who_uses_up_the_open_tries_cant_stop_the_student(client):
    _register(client)
    code = last_code(client, EMAIL)
    stranger = from_ip(client, "198.51.100.7")
    for password in (None, None, None, JUNK, JUNK, None, JUNK):  # 5 open tries, then more
        r = _verify(client, EMAIL, _wrong(code), password, stranger)
        assert (r.status_code, r.json()) == (400, INVALID)
    r = _verify(client, EMAIL, code, PASSWORD, from_ip(client, "203.0.113.5"))
    assert r.status_code == 200, r.text
    assert _login(client, PASSWORD) == 200


def test_tries_without_the_sign_ups_password_never_count_against_it(client, db):
    _register(client)
    code = last_code(client, EMAIL)
    _use_up_open_tries(client, EMAIL, code)
    for i in range(20):
        r = _verify(client, EMAIL, _wrong(code), JUNK, from_ip(client, f"198.51.100.{i % 4 + 1}"))
        assert (r.status_code, r.json()) == (400, INVALID), i
    assert _pending(db) == (0, "Riya")
    assert _verify(client, EMAIL, code, PASSWORD).status_code == 200


def test_the_password_tier_does_the_same_work_whether_or_not_a_sign_up_is_waiting(
    client, argon2_runs
):
    _register(client)
    code = last_code(client, EMAIL)
    _use_up_open_tries(client, EMAIL, code)
    _use_up_open_tries(client, NOBODY, code)
    argon2_runs.clear()
    pending = _verify(client, EMAIL, _wrong(code), JUNK)
    nobody = _verify(client, NOBODY, _wrong(code), JUNK)
    assert (pending.status_code, pending.json()) == (nobody.status_code, nobody.json())
    assert (nobody.status_code, nobody.json()) == (400, INVALID)
    assert argon2_runs == [True, False]  # the second against the dummy hash


def test_a_sign_up_ending_gives_no_open_tries_back(client, db, argon2_runs):
    """Review (2026-12-02): open tries were counted per code, so when a waiting sign-up expired
    and was swept, its address started a fresh count while one with no sign-up kept its spent
    one. Which tier a try then landed in (Argon2 or not) said a sign-up had been waiting. They
    are counted per address."""
    _register(client)
    code = last_code(client, EMAIL)
    _use_up_open_tries(client, EMAIL, code)
    _use_up_open_tries(client, NOBODY, code)
    _expire(db)
    client.portal.call(sweep, client.app.state.sessionmaker, client.app.state.hub)
    argon2_runs.clear()
    was_waiting = _verify(client, EMAIL, _wrong(code), JUNK)
    never = _verify(client, NOBODY, _wrong(code), JUNK)
    assert (was_waiting.status_code, was_waiting.json()) == (never.status_code, never.json())
    assert argon2_runs == [False, False]  # both in the password tier, on the dummy hash


def test_register_and_resend_give_the_open_tries_back_alike(client, argon2_runs):
    """A new code brings fresh open tries; an address with no sign-up gets them back the same
    way, so the next verify's tier says nothing about whether one is waiting."""
    _register(client)
    code = last_code(client, EMAIL)
    _use_up_open_tries(client, EMAIL, code)
    _use_up_open_tries(client, NOBODY, code)
    for email in (EMAIL, NOBODY):
        assert client.post("/auth/resend-verification", json={"email": email}).status_code == 202
    argon2_runs.clear()
    fresh = _verify(client, EMAIL, _wrong(last_code(client, EMAIL)), JUNK)
    never = _verify(client, NOBODY, _wrong(code), JUNK)
    assert (fresh.status_code, fresh.json()) == (never.status_code, never.json()) == (400, INVALID)
    assert argon2_runs == []  # both open tries again: a wrong code runs no Argon2
    _register(client, ANNA)
    anna = last_code(client, ANNA)
    _use_up_open_tries(client, ANNA, anna)
    _register(client, ANNA)
    argon2_runs.clear()  # register makes its own check
    assert _verify(client, ANNA, _wrong(last_code(client, ANNA)), JUNK).status_code == 400
    assert argon2_runs == []  # registering again gave Anna's address its open tries back


@pytest.mark.parametrize("roll_no", ["21CS\x00001", "21CS\n001", "21CS\x1b[31m"])
def test_a_roll_no_with_control_characters_is_refused(client, db, roll_no):
    """Audit run-19: a NUL in roll_no failed in the database (a 500) after the open tries had
    been given back; other control characters reached staff screens."""
    body = {"name": "Riya", "email": EMAIL, "password": PASSWORD, "roll_no": roll_no}
    r = client.post("/auth/register", json=body)
    assert r.status_code == 422, r.text
    assert db.execute(text("SELECT count(*) FROM pending_registrations")).scalar() == 0


def test_a_register_that_fails_before_its_new_code_gives_no_open_tries_back(
    client, monkeypatch, argon2_runs
):
    """Audit run-19: register gave the open tries back before the new code was saved, so a
    register that then failed left the old code with fresh tries (up to 23 guesses, not 8).
    They come back only once the code has been replaced."""
    _register(client)
    code = last_code(client, EMAIL)
    _use_up_open_tries(client, EMAIL, code)

    async def broken(password):
        raise RuntimeError("the database refused the sign-up")

    real = verification.hash_password_async
    monkeypatch.setattr(verification, "hash_password_async", broken)
    with pytest.raises(RuntimeError):
        _register(client)
    monkeypatch.setattr(verification, "hash_password_async", real)  # argon2_runs stays patched
    assert last_code(client, EMAIL) == code  # the old code is still the live one
    argon2_runs.clear()
    r = _verify(client, EMAIL, _wrong(code), JUNK)
    assert (r.status_code, r.json()) == (400, INVALID)
    assert argon2_runs == [True]  # still the password tier: no open try came back


def test_the_password_tier_runs_a_few_argon2_checks_an_hour_per_ip(client, monkeypatch):
    monkeypatch.setattr(auth, "VERIFY_CONTESTED_PER_IP", Limit(max_hits=3, window_seconds=3600))
    _register(client)
    code = last_code(client, EMAIL)
    _register(client, ANNA)
    anna_code = last_code(client, ANNA)
    _use_up_open_tries(client, EMAIL, code)
    _use_up_open_tries(client, ANNA, anna_code)
    stranger = from_ip(client, "198.51.100.7")
    for i in range(3):
        r = _verify(client, EMAIL, _wrong(code), JUNK, stranger)
        assert (r.status_code, r.json()) == (400, INVALID), i
    r = _verify(client, EMAIL, _wrong(code), JUNK, stranger)
    assert (r.status_code, r.json()) == (429, {"detail": too_many_message(r)})
    elsewhere = _verify(client, EMAIL, _wrong(code), JUNK, from_ip(client, "198.51.100.8"))
    assert (elsewhere.status_code, elsewhere.json()) == (400, INVALID)
    # A right code gives its try back: two typos and the right code leave room for one more.
    student = from_ip(client, "203.0.113.5")
    for _ in range(2):
        assert _verify(client, EMAIL, _wrong(code), PASSWORD, student).json() == INVALID
    assert _verify(client, EMAIL, code, PASSWORD, student).status_code == 200
    r = _verify(client, ANNA, _wrong(anna_code), JUNK, student)
    assert (r.status_code, r.json()) == (400, INVALID)


def test_the_password_holder_gets_a_few_more_tries_after_the_open_ones(client):
    _register(client)
    code = last_code(client, EMAIL)
    for i in range(5 + OWNER_TRIES - 1):
        r = _verify(client, EMAIL, _wrong(code), PASSWORD)
        assert (r.status_code, r.json()) == (400, INVALID), i
    r = _verify(client, EMAIL, code, PASSWORD)
    assert r.status_code == 200, r.text


def test_the_password_holders_own_tries_run_out_too(client, db):
    """5 + OWNER_TRIES guesses at a code in all, for whoever holds the sign-up's password."""
    _register(client)
    code = last_code(client, EMAIL)
    for i in range(5 + OWNER_TRIES):
        r = _verify(client, EMAIL, _wrong(code), PASSWORD)
        assert (r.status_code, r.json()) == (400, INVALID), i
    r = _verify(client, EMAIL, code, PASSWORD)
    assert (r.status_code, r.json()) == (400, INVALID)
    assert _users(db) == 0


def test_the_code_alone_cant_finish_a_sign_up_once_the_open_tries_are_gone(client, db):
    """Apps from before verify sent the password (build 5) get today's dead-code answer: the
    password tier needs the password (owner, 2026-12-02: required later)."""
    _register(client)
    code = last_code(client, EMAIL)
    _use_up_open_tries(client, EMAIL, code)
    r = _verify(client, EMAIL, code)
    assert (r.status_code, r.json()) == (400, INVALID)
    assert _users(db) == 0


def test_a_right_code_with_another_password_in_the_password_tier_says_only_invalid(client, db):
    """Not the mismatch message (owner decision D2): it would tell anyone, uncounted, that a
    code was right."""
    _register(client)
    code = last_code(client, EMAIL)
    _use_up_open_tries(client, EMAIL, code)
    r = _verify(client, EMAIL, code, OTHER)
    assert (r.status_code, r.json()) == (400, INVALID)
    assert _pending(db) == (0, "Riya")
    assert _verify(client, EMAIL, code, PASSWORD).status_code == 200


def _open_tries_used(db) -> int:
    used = db.execute(text("SELECT count(*) FROM rate_limit_hits WHERE scope = 'verify:code'"))
    count = used.scalar_one()
    db.commit()
    return count


def test_a_burst_of_wrong_codes_spends_only_the_open_tries(client, db, argon2_runs):
    """Sent at once, as a script would: exactly 5 land as open tries (no Argon2), and the rest
    each run one check in the password tier, counted on the IP."""
    _register(client)
    code = last_code(client, EMAIL)
    argon2_runs.clear()
    bodies = [{"email": EMAIL, "code": _wrong(code), "password": OTHER} for _ in range(10)]
    assert _at_once(client, "verify-email", bodies, {}) == Counter({400: 10})
    assert _open_tries_used(db) == 5
    assert argon2_runs == [True] * 5
    assert _pending(db) == (0, "Riya")
    assert _verify(client, EMAIL, code).json() == INVALID
    assert _verify(client, EMAIL, code, PASSWORD).status_code == 200


@pytest.mark.parametrize("how", ["resend", "register"])
def test_a_new_code_brings_fresh_open_tries(client, db, how):
    _register(client)
    code = last_code(client, EMAIL)
    _use_up_open_tries(client, EMAIL, code)
    for _ in range(2):
        assert _verify(client, EMAIL, _wrong(code), PASSWORD).json() == INVALID
    assert _pending(db) == (2, "Riya")
    if how == "resend":
        assert client.post("/auth/resend-verification", json={"email": EMAIL}).status_code == 202
    else:
        assert _register(client).status_code == 202
    new = last_code(client, EMAIL)
    assert _pending(db) == (0, "Riya")
    for i in range(4):
        r = _verify(client, EMAIL, _wrong(new))
        assert (r.status_code, r.json()) == (400, INVALID), i
    r = _verify(client, EMAIL, new)  # the 5th open try: the code alone still works
    assert r.status_code == 200, r.text


def test_a_new_code_request_gives_an_address_with_no_sign_up_fresh_open_tries(client, argon2_runs):
    """As it does for a sign-up (its new code has tries of its own): otherwise which tier a
    verify lands in after a resend would say whether a sign-up is waiting."""
    _use_up_open_tries(client, NOBODY, "123456")
    r = client.post("/auth/resend-verification", json={"email": NOBODY})
    assert r.status_code == 202
    argon2_runs.clear()
    r = _verify(client, NOBODY, "123457", JUNK)
    assert (r.status_code, r.json()) == (400, INVALID)
    assert argon2_runs == []  # an open try


def test_a_sign_up_registered_again_finishes_in_the_password_tier_only_with_its_password(
    client, db
):
    _register(client, password=OTHER, name="Not Riya")
    _register(client, name="Riya Sharma")  # marked; Riya's password is the sign-up's now
    code = last_code(client, EMAIL)
    _use_up_open_tries(client, EMAIL, code)
    r = _verify(client, EMAIL, code)
    assert (r.status_code, r.json()) == (400, INVALID)  # not the restart: no code is compared
    assert _pending(db) == (0, "Riya Sharma")
    r = _verify(client, EMAIL, code, PASSWORD)
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "Riya Sharma"


@contextmanager
def _statements(client):
    """Every SQL statement the request pool and the rate limiter's pool run, in order."""
    seen: list[tuple[str, str]] = []
    engines = {
        "app": client.app.state.sessionmaker.kw["bind"].sync_engine,
        "limiter": client.app.state.limiter_sessionmaker.kw["bind"].sync_engine,
    }
    notes = {}
    for name, engine in engines.items():

        def note(_conn, _cursor, statement, _params, _context, _many, name=name):
            seen.append((name, statement))

        notes[name] = note
        event.listen(engine, "before_cursor_execute", note)
    try:
        yield seen
    finally:
        for name, engine in engines.items():
            event.remove(engine, "before_cursor_execute", notes[name])


def test_a_wrong_code_runs_the_same_statements_whatever_it_finds(client, db):
    """Timing: in the open tier, a sign-up and no sign-up do the same database work; in the
    password tier, the sign-up's password and any other one do."""
    _register(client)
    code = last_code(client, EMAIL)
    with _statements(client) as pending:
        assert _verify(client, EMAIL, _wrong(code)).json() == INVALID
    with _statements(client) as nobody:
        assert _verify(client, NOBODY, _wrong(code)).json() == INVALID
    assert pending == nobody
    assert pending
    _use_up_open_tries(client, EMAIL, code)
    with _statements(client) as theirs:
        assert _verify(client, EMAIL, _wrong(code), PASSWORD).json() == INVALID
    with _statements(client) as junk:
        assert _verify(client, EMAIL, _wrong(code), JUNK).json() == INVALID
    assert theirs == junk
    assert _pending(db) == (1, "Riya")  # only the sign-up's own password counted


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


def test_a_failed_code_email_logs_no_address_or_provider_answer(client, monkeypatch, caplog):
    async def refuse(email):
        raise RuntimeError(f"Resend answered 422: {email.to} is not allowed")

    monkeypatch.setattr(client.app.state.mailer, "send", refuse)
    assert _register(client).status_code == 503
    assert "could not send verification email (RuntimeError)" in caplog.text
    assert EMAIL not in caplog.text and "Resend answered" not in caplog.text


def test_verified_at_is_set_when_the_account_is_created(client, db):
    register(client, EMAIL)
    verified_at = db.execute(text("SELECT email_verified_at FROM users")).scalar_one()
    assert abs((verified_at - datetime.now(UTC)).total_seconds()) < 60
