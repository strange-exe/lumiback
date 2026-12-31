"""Auth: registration rules, login, token validation, refresh rotation (A10), limits (A12)."""

import hashlib
import uuid
from datetime import UTC, datetime, timedelta

import jwt
import pytest
from pydantic import ValidationError
from sqlalchemy import text

from app.schemas import ContactsIn, HostelContactIn, HostelIn
from app.security.tokens import create_access_token
from tests.conftest import FAKE_SECRET
from tests.helpers import PASSWORD, auth_header, from_ip, login, register, too_many_message
from tests.test_password_reset import reset, reset_token

# ---------- registration ----------


def test_register_stores_argon2_hash_and_lowercase_email(client, db):
    user = register(client, "Riya.Sharma@GEU.ac.in", "Riya Sharma")
    assert user["email"] == "riya.sharma@geu.ac.in"
    stored = db.execute(text("SELECT password_hash FROM users")).scalar_one()
    assert stored.startswith("$argon2id$")
    assert PASSWORD not in stored


@pytest.mark.parametrize(
    ("password", "reason"),
    [
        ("short1", "at least 10"),
        ("password123", "too common"),
        ("aaaaaaaaaaaa", "too common"),
        ("riyasharma-2029", "name or email"),
    ],
)
def test_register_rejects_weak_passwords(client, password, reason):
    r = client.post(
        "/auth/register",
        json={"name": "Riya Sharma", "email": "riyasharma@geu.ac.in", "password": password},
    )
    assert r.status_code == 422
    assert reason in r.text
    assert password not in r.text  # never echo the password back


@pytest.mark.parametrize(
    "name",
    [
        "Riya" + chr(13) + chr(10) + "Bcc: x@example.com",  # CR LF: a header in an email subject
        "Riya" + chr(10) + "Sharma",
        "Riya" + chr(13),  # even at the end, where stripping would hide it
        "Riya" + chr(0) + "Sharma",
        "Riya" + chr(9) + "Sharma",  # a tab is a control character too
        "Riya" + chr(0x7F),
        "Riya" + chr(0x85) + "Sharma",  # NEL: a C1 line break
        "Riya " + chr(0x202E) + "amrahS",  # right-to-left override (Cf)
        "Riya" + chr(0x200B) + "Sharma",  # zero-width space (Cf)
        chr(0xFEFF) + "Riya",  # byte-order mark (Cf)
    ],
)
def test_register_refuses_control_and_format_characters_in_the_name(client, db, name):
    r = client.post(
        "/auth/register", json={"name": name, "email": "riya@example.com", "password": PASSWORD}
    )
    assert r.status_code == 422, r.text
    assert db.execute(text("SELECT count(*) FROM pending_registrations")).scalar_one() == 0


@pytest.mark.parametrize(
    "name",
    [
        "Riya" + chr(0x2028) + "Sharma",  # line separator (Zl): a line break in a greeting
        "Riya" + chr(0x2029) + "Sharma",  # paragraph separator (Zp)
        chr(0x200D) + chr(0x200C),  # only joiners: allowed inside a name, never a name alone
        chr(0x3164),  # Hangul filler: a "letter" that shows nothing
        chr(0x115F) + chr(0x3164),  # Hangul choseong filler + filler
        chr(0x3164) + " " + chr(0x200D),
        "-'.",  # no letter or digit at all
    ],
)
def test_register_refuses_names_that_break_lines_or_show_nothing(client, db, name):
    r = client.post(
        "/auth/register", json={"name": name, "email": "riya@example.com", "password": PASSWORD}
    )
    assert r.status_code == 422, r.text
    assert db.execute(text("SELECT count(*) FROM pending_registrations")).scalar_one() == 0


PERSON_NAME_REFUSED = [
    "Sunita" + chr(13) + chr(10) + "Bcc: x@example.com",
    "Sunita" + chr(0x202E) + "amrahS",
    "Sunita" + chr(0x200B) + "Sharma",
    "Sunita" + chr(0x2028) + "Sharma",
    chr(0x200D),
    chr(0x3164),
    chr(0x115F),
]
RELATION_REFUSED = [
    "Mother" + chr(10) + "Bcc: x@example.com",
    "Mother" + chr(0x202E),
    chr(0xFEFF) + "Mother",
    "Mo" + chr(0x2029) + "ther",
]
CONTACTS_OK = {
    "phone": "9876543210",
    "emergency_name": "Sunita Sharma",
    "emergency_relation": "Mother",
    "emergency_phone": "9123456789",
}


@pytest.mark.parametrize("name", PERSON_NAME_REFUSED)
def test_emergency_and_warden_names_refuse_control_format_and_empty_looking_text(name):
    with pytest.raises(ValidationError):
        ContactsIn(**{**CONTACTS_OK, "emergency_name": name})
    with pytest.raises(ValidationError):
        HostelContactIn(warden_name=name)
    with pytest.raises(ValidationError):
        HostelIn(name="Hostel A", rule_set_id=uuid.uuid4(), warden_name=name)


@pytest.mark.parametrize("relation", RELATION_REFUSED)
def test_the_emergency_relation_refuses_control_and_format_characters(relation):
    with pytest.raises(ValidationError):
        ContactsIn(**{**CONTACTS_OK, "emergency_relation": relation})


def test_person_names_keep_any_script_and_the_joiners():
    malayalam = "".join(map(chr, (0xD28, 0xD3F, 0xD24, 0xD4D, 0x200D, 0xD2F)))
    contacts = ContactsIn(
        **{**CONTACTS_OK, "emergency_name": f"  {malayalam} ", "emergency_relation": "Guardian"}
    )
    assert contacts.emergency_name == malayalam
    assert HostelContactIn(warden_name="Mr. D'Souza").warden_name == "Mr. D'Souza"


def test_register_keeps_names_in_any_script(client):
    hindi = "".join(map(chr, (0x930, 0x93F, 0x92F, 0x93E)))  # a Devanagari name, with its marks
    user = register(client, "riya@example.com", f"Riya {hindi} D'Souza-Verma")
    assert user["name"] == f"Riya {hindi} D'Souza-Verma"


def test_register_keeps_the_zero_width_joiners_indic_names_use(client):
    # Malayalam and Devanagari spell some names with ZWJ (U+200D) or ZWNJ (U+200C); both are
    # format characters, but they are part of the name, so they are allowed.
    malayalam = "".join(map(chr, (0xD28, 0xD3F, 0xD24, 0xD4D, 0x200D, 0xD2F)))
    hindi = "".join(map(chr, (0x915, 0x94D, 0x200C, 0x937)))
    for i, name in enumerate((malayalam, hindi)):
        user = register(client, f"joiner{i}@example.com", name)
        assert user["name"] == name


def test_register_rejects_duplicate_email_case_insensitively(client):
    register(client, "dup@example.com")
    r = client.post(
        "/auth/register", json={"name": "X", "email": "DUP@example.com", "password": PASSWORD}
    )
    assert r.status_code == 409


def test_register_rejects_unknown_fields(client):
    r = client.post(
        "/auth/register",
        json={"name": "X", "email": "x@example.com", "password": PASSWORD, "role": "admin"},
    )
    assert r.status_code == 422


def test_validation_errors_never_echo_submitted_values(client):
    secret = "x" * 2000  # over the login max length -> 422
    r = client.post("/auth/login", json={"email": "not-an-email", "password": secret})
    assert r.status_code == 422
    assert secret not in r.text
    assert "not-an-email" not in r.text
    assert all(set(e) <= {"type", "loc", "msg"} for e in r.json()["detail"])


REGISTER_TRIES_PER_IP = 300  # app.api.auth.REGISTER_PER_IP: sign-up tries per IP per hour


def test_register_is_rate_limited_per_ip(client, clock, breaches):
    # A breached password is refused after the per-IP count (and before any hashing or email),
    # so these tries are cheap and still count: sized for a hostel's sign-up hour on one NAT.
    breaches.breached.add(PASSWORD)
    for i in range(REGISTER_TRIES_PER_IP):
        r = client.post(
            "/auth/register", json={"name": "X", "email": f"u{i}@example.com", "password": PASSWORD}
        )
        assert r.status_code == 422, (i, r.text)
    r = client.post(
        "/auth/register", json={"name": "X", "email": "u99@example.com", "password": PASSWORD}
    )
    assert r.status_code == 429
    assert r.json()["detail"] == too_many_message(r)
    assert 0 < int(r.headers["Retry-After"]) <= 3600


# ---------- login ----------


def test_login_returns_working_tokens(client):
    user = register(client, "a@example.com")
    tokens = login(client, "A@example.com")
    assert tokens["token_type"] == "bearer"
    assert tokens["expires_in"] == 900
    me = client.get("/auth/me", headers=auth_header(tokens))
    assert me.status_code == 200
    assert me.json()["id"] == user["id"]


def test_wrong_password_and_unknown_email_look_identical(client):
    register(client, "a@example.com")
    wrong = client.post("/auth/login", json={"email": "a@example.com", "password": "nope-nope-1"})
    unknown = client.post("/auth/login", json={"email": "z@example.com", "password": PASSWORD})
    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json() == unknown.json()


def _wrong(client, email: str = "a@example.com"):
    return client.post("/auth/login", json={"email": email, "password": "wrong-pass-1"})


def test_email_locked_after_five_failures_even_with_correct_password(client, clock):
    register(client, "a@example.com")
    for _ in range(4):
        assert _wrong(client).status_code == 401
    # The 5th wrong password in a row says so, so the apps can offer a password reset now.
    fifth = _wrong(client)
    assert fifth.status_code == 429
    assert fifth.json()["detail"]["code"] == "login_locked"
    assert "Reset your password" in fifth.json()["detail"]["message"]
    assert 0 < int(fifth.headers["Retry-After"]) <= 15 * 60
    locked = client.post("/auth/login", json={"email": "a@example.com", "password": PASSWORD})
    assert locked.status_code == 429
    assert locked.json()["detail"]["code"] == "login_locked"
    assert "Retry-After" in locked.headers

    clock.advance(15 * 60 + 1)  # window passes
    assert (
        client.post(
            "/auth/login", json={"email": "a@example.com", "password": PASSWORD}
        ).status_code
        == 200
    )


def test_successful_login_resets_failure_count(client, clock):
    register(client, "a@example.com")
    for _ in range(4):
        client.post("/auth/login", json={"email": "a@example.com", "password": "wrong-pass-1"})
    login(client, "a@example.com")
    for _ in range(4):
        client.post("/auth/login", json={"email": "a@example.com", "password": "wrong-pass-1"})
    assert login(client, "a@example.com")  # not locked: counter restarted after success


def test_lockout_looks_the_same_for_unknown_emails(client):
    register(client, "a@example.com")
    for _ in range(4):
        _wrong(client)
        _wrong(client, "z@example.com")
    known, unknown = _wrong(client), _wrong(client, "z@example.com")
    assert known.status_code == unknown.status_code == 429
    assert known.json() == unknown.json()


IP_ACCOUNTS = 50  # app.api.auth.LOGIN_ACCOUNTS_PER_IP: accounts one IP may get wrong per 15 min


def test_login_is_rate_limited_per_ip_across_emails(client, clock):
    for i in range(IP_ACCOUNTS):
        client.post("/auth/login", json={"email": f"x{i}@example.com", "password": "whatever-1"})
    r = client.post("/auth/login", json={"email": "new@example.com", "password": "whatever-1"})
    assert r.status_code == 429
    assert r.json()["detail"] == too_many_message(r)  # not an email lockout


def test_right_passwords_do_not_use_up_the_ip_limit(client, clock):
    # One hostel network can be one IP: students signing in correctly never block the next one.
    register(client, "a@example.com")
    register(client, "b@example.com")
    for _ in range(13):  # 26 right passwords from the IP, under each account's own cap
        assert login(client, "a@example.com")
        assert login(client, "b@example.com")
    for i in range(IP_ACCOUNTS):
        assert _wrong(client, f"x{i}@example.com").status_code == 401  # all still allowed
    assert _wrong(client, "y@example.com").status_code == 429


# A campus puts thousands of students behind a few NAT addresses. Addresses with no account
# stand in for most students below: sign-in answers them exactly like a wrong password (and
# sign-ups are limited per IP), so the per-IP limit can't tell them apart either.


def test_students_mistyping_once_behind_one_ip_do_not_block_the_next(client, clock):
    register(client, "next@example.com")
    for i in range(25):  # 25 different students, one typo each, none signed in yet
        assert _wrong(client, f"student{i}@example.com").status_code == 401
    assert login(client, "next@example.com")  # the 26th student signs in fine


def test_a_students_own_typos_count_once_and_signing_in_takes_them_back(client, clock):
    register(client, "s@example.com")
    for i in range(IP_ACCOUNTS - 1):
        assert _wrong(client, f"x{i}@example.com").status_code == 401
    for _ in range(3):  # three typos, one account: the IP's last place, taken once
        assert _wrong(client, "s@example.com").status_code == 401
    assert _wrong(client, "y@example.com").status_code == 429  # the IP is full for new accounts
    # A student already counted may still try again (their own account's limit applies), and
    # the right password shows the typos weren't guesses: the place goes back to the IP.
    assert login(client, "s@example.com")
    assert _wrong(client, "y@example.com").status_code == 401
    assert _wrong(client, "z@example.com").status_code == 429


def test_one_account_hammered_from_one_ip_still_locks(client, clock):
    register(client, "a@example.com")
    for _ in range(4):
        assert _wrong(client).status_code == 401
    assert _wrong(client).json()["detail"]["code"] == "login_locked"  # the 5th in a row
    right = client.post("/auth/login", json={"email": "a@example.com", "password": PASSWORD})
    assert right.status_code == 429
    assert right.json()["detail"]["code"] == "login_locked"
    # The account's limit is what stops guessing it; the IP counted it once, not 5 times.
    for i in range(IP_ACCOUNTS - 1):
        assert _wrong(client, f"x{i}@example.com").status_code == 401
    assert _wrong(client, "y@example.com").status_code == 429


def test_spraying_many_accounts_from_one_ip_is_still_throttled(client, clock):
    register(client, "victim@example.com")
    for i in range(IP_ACCOUNTS):  # one guess each on many accounts: the per-account limit
        assert _wrong(client, f"x{i}@example.com").status_code == 401  # never fires
    r = _wrong(client, "y@example.com")
    assert r.status_code == 429
    assert r.json()["detail"] == too_many_message(r)
    assert 0 < int(r.headers["Retry-After"]) <= 15 * 60
    # Checked before the password, so the right one is refused too: no guess gets through.
    right = client.post("/auth/login", json={"email": "victim@example.com", "password": PASSWORD})
    assert right.status_code == 429
    for i in range(IP_ACCOUNTS):  # going back over accounts already tried adds no account
        assert _wrong(client, f"x{i}@example.com").status_code == 401
    assert _wrong(client, "y@example.com").status_code == 429
    clock.advance(15 * 60 + 1)  # the window passes
    assert login(client, "victim@example.com")


IP_WRONG_PASSWORDS = 100  # app.api.auth.LOGIN_FAILURES_PER_IP: wrong passwords per IP per 15 min


def test_one_ip_can_lock_out_at_most_twenty_named_students(client, clock):
    """5 wrong passwords lock an account for 15 minutes. Counting accounts alone (50 per IP)
    would let one IP spend 5 on each of 50 chosen students and keep all 50 locked out; the
    IP's total of wrong passwords stops it after 100 / 5 = 20."""
    register(client, "victim@example.com")
    for i in range(IP_WRONG_PASSWORDS // 5):
        for _ in range(4):
            assert _wrong(client, f"s{i}@example.com").status_code == 401
        assert _wrong(client, f"s{i}@example.com").json()["detail"]["code"] == "login_locked"
    r = _wrong(client, "victim@example.com")  # the 21st student is never tried
    assert r.status_code == 429
    assert r.json()["detail"] == too_many_message(r)  # not a lockout
    assert 0 < int(r.headers["Retry-After"]) <= 15 * 60
    assert _wrong(client, "s0@example.com").status_code == 429  # nor any account counted
    # The victim's own account was never touched: they sign in from their phone's network.
    elsewhere = client.post(
        "/auth/login",
        json={"email": "victim@example.com", "password": PASSWORD},
        headers=from_ip(client, "198.51.100.20"),
    )
    assert elsewhere.status_code == 200, elsewhere.text
    clock.advance(15 * 60 + 1)  # the window passes: the IP may try again
    assert _wrong(client, "y@example.com").status_code == 401


def test_students_who_mistype_and_then_sign_in_never_add_up(client, clock):
    """Behind one campus IP, more wrong passwords than the IP's total, from fewer students than
    its account count: each right password gives that student's typos back."""
    students = [f"s{i}@example.com" for i in range(35)]
    for email in [*students, "next@example.com"]:
        register(client, email)
    for email in students:  # 35 students x 3 typos = 105 wrong passwords from one IP
        for _ in range(3):
            assert _wrong(client, email).status_code == 401
        assert login(client, email)
    assert login(client, "next@example.com")
    assert _wrong(client, "new@example.com").status_code == 401  # nothing is left counted


def test_a_password_reset_gives_a_students_typos_back_to_the_ip(client, clock):
    """A student who forgot their password mistypes it, then resets it from the same network:
    that proves the typos were theirs, like signing in does."""
    register(client, "s@example.com")
    for _ in range(3):
        assert _wrong(client, "s@example.com").status_code == 401
    for i in range(24):  # 3 + 24 x 4 + 1 = the IP's 100 wrong passwords, from 26 accounts
        for _ in range(4):
            assert _wrong(client, f"x{i}@example.com").status_code == 401
    assert _wrong(client, "y@example.com").status_code == 401
    assert _wrong(client, "z@example.com").status_code == 429
    assert client.post("/auth/forgot-password", json={"email": "s@example.com"}).status_code == 202
    r = reset(client, reset_token(client, "s@example.com"))
    assert r.status_code == 200, r.text
    for _ in range(3):  # s@'s three places are back
        assert _wrong(client, "z@example.com").status_code == 401
    assert _wrong(client, "z@example.com").status_code == 429


def test_sign_ins_to_one_account_are_bounded_even_with_the_right_password(client, clock):
    """Audit run-16: a right password takes its hits back, so one account's own password could
    drive unlimited sign-ins (an Argon2 run of 64 MiB and a new refresh token each). Every try
    on an account counts here, right or wrong, and none is taken back."""
    register(client, "a@example.com")
    for _ in range(20):
        assert login(client, "a@example.com")
    r = client.post("/auth/login", json={"email": "a@example.com", "password": PASSWORD})
    assert r.status_code == 429
    assert r.json()["detail"] == too_many_message(r)
    # The same for an address with no account: nothing tells the two apart.
    for _ in range(20):
        client.post("/auth/login", json={"email": "z@example.com", "password": PASSWORD})
    clock.advance(15 * 60 + 1)  # the window passes: other accounts were never affected
    assert login(client, "a@example.com")


def test_tries_on_a_locked_email_do_not_use_up_the_ip_limit(client, clock):
    # No password is checked while an email is locked, so retrying it isn't guessing.
    for _ in range(5):
        _wrong(client)
    for _ in range(30):
        assert _wrong(client).json()["detail"]["code"] == "login_locked"
    for i in range(IP_ACCOUNTS - 1):  # a@ is one account, however often it was tried
        assert _wrong(client, f"x{i}@example.com").status_code == 401
    assert _wrong(client, "y@example.com").status_code == 429


# ---------- access tokens ----------


def _me(client, token: str):
    return client.get("/auth/me", headers={"Authorization": f"Bearer {token}"})


def test_me_requires_a_token(client):
    r = client.get("/auth/me")
    assert r.status_code == 401
    assert r.headers["WWW-Authenticate"] == "Bearer"


def test_expired_access_token_rejected(client):
    user = register(client, "a@example.com")
    old = create_access_token(
        uuid.UUID(user["id"]), FAKE_SECRET, now=datetime.now(UTC) - timedelta(minutes=16)
    )
    assert _me(client, old).status_code == 401


def test_token_signed_with_another_secret_rejected(client):
    user = register(client, "a@example.com")
    forged = create_access_token(uuid.UUID(user["id"]), "another-secret-" + "z" * 40)
    assert _me(client, forged).status_code == 401


def test_unsigned_alg_none_token_rejected(client):
    user = register(client, "a@example.com")
    now = datetime.now(UTC)
    payload = {
        "sub": user["id"],
        "typ": "access",
        "iss": "outing-api",
        "iat": now,
        "exp": now + timedelta(minutes=5),
    }
    unsigned = jwt.encode(payload, key=None, algorithm="none")
    assert _me(client, unsigned).status_code == 401


def test_refresh_token_cannot_be_used_as_access_token(client):
    register(client, "a@example.com")
    tokens = login(client, "a@example.com")
    assert _me(client, tokens["refresh_token"]).status_code == 401


def test_token_of_deleted_user_rejected(client, db):
    register(client, "a@example.com")
    tokens = login(client, "a@example.com")
    db.execute(text("DELETE FROM users"))
    db.commit()
    assert client.get("/auth/me", headers=auth_header(tokens)).status_code == 401


# ---------- refresh tokens (A10) ----------


def _refresh(client, token: str, headers: dict[str, str] | None = None):
    return client.post("/auth/refresh", json={"refresh_token": token}, headers=headers)


def _renewed(client, token: str) -> str:
    r = _refresh(client, token)
    assert r.status_code == 200, r.text
    return r.json()["refresh_token"]


def test_everyone_signed_in_behind_one_campus_ip_can_renew(client, clock):
    """Every app renews its 15-minute access token, so one campus NAT carries hundreds of
    renewals a minute (30 a minute per IP used to sign the campus out). A live sign-in's renewal
    is counted per sign-in and per account, never against the IP."""
    register(client, "a@example.com")
    register(client, "b@example.com")
    devices = [login(client, e)["refresh_token"] for e in ["a@example.com", "b@example.com"] * 10]
    for _ in range(4):  # 20 signed-in devices x 4 = 80 renewals in one minute, one IP
        devices = [_renewed(client, t) for t in devices]


RENEWALS_PER_SIGN_IN = 20  # app.api.auth.RENEW_PER_SIGN_IN: per hour (an app needs about 4)
RENEWALS_PER_USER = 60  # app.api.auth.RENEW_PER_USER: per hour, across all of one's sign-ins


def test_one_sign_in_cannot_renew_without_bound(client, clock):
    """Token abuse: a script holding one live sign-in can't spin it round (each renewal writes
    a token row, kept 37 days), from any IP. A real app renews about once in 15 minutes."""
    register(client, "a@example.com")
    token = login(client, "a@example.com")["refresh_token"]
    for _ in range(RENEWALS_PER_SIGN_IN):
        token = _renewed(client, token)
    r = _refresh(client, token, from_ip(client, "198.51.100.31"))  # a new IP doesn't help
    assert r.status_code == 429
    assert r.json()["detail"] == too_many_message(r)
    assert 0 < int(r.headers["Retry-After"]) <= 3600
    other = login(client, "a@example.com")["refresh_token"]  # another sign-in has its own
    assert _renewed(client, other)
    clock.advance(3601)
    assert _renewed(client, token)  # refused before rotating: the token wasn't spent


def test_one_account_cannot_renew_without_bound_across_sign_ins(client, clock):
    """Signing in again for a fresh sign-in (20 tries per 15 minutes) doesn't lift the bound:
    one account's renewals are capped across every sign-in it has."""
    register(client, "a@example.com")
    register(client, "b@example.com")
    sign_ins = [login(client, "a@example.com")["refresh_token"] for _ in range(4)]
    renewals = 0
    for i, token in enumerate(sign_ins[:3]):
        for _ in range(RENEWALS_PER_SIGN_IN):
            token = _renewed(client, token)
            renewals += 1
        sign_ins[i] = token
    assert renewals == RENEWALS_PER_USER
    r = _refresh(client, sign_ins[3])  # a sign-in never renewed: the account is at its cap
    assert r.status_code == 429
    assert 0 < int(r.headers["Retry-After"]) <= 3600
    assert _renewed(client, login(client, "b@example.com")["refresh_token"])  # others unaffected
    clock.advance(3601)
    assert _renewed(client, sign_ins[3])


RETRIES_PER_TOKEN = 15  # app.api.auth.RETRIES_PER_TOKEN: per RETRY_WINDOW


def test_retries_of_one_lost_answer_are_bounded(client, db):
    """Each retry writes a token row like a renewal does (audit run-20), so retrying one
    retired token over and over is bounded, from any IP."""
    register(client, "a@example.com")
    first = login(client, "a@example.com")["refresh_token"]
    _renewed(client, first)  # the rotation, its answer lost
    for i in range(RETRIES_PER_TOKEN):
        assert _refresh(client, first, from_ip(client, f"198.51.100.{40 + i}")).status_code == 200
    r = _refresh(client, first, from_ip(client, "198.51.100.90"))
    assert r.status_code == 429
    rows = db.execute(text("SELECT count(*) FROM refresh_tokens")).scalar_one()
    assert rows == RETRIES_PER_TOKEN + 2  # the sign-in's token, the rotation, one per retry


def test_retries_of_a_token_rotated_just_before_it_expired_are_bounded(client, db):
    """Audit run-21 NV-3: a token rotated in its last RETRY_WINDOW is past its own expiry when
    retried, yet still a retry (rotate() accepts it). It must be counted per token like any
    retry, not per IP only, or each retry from a new IP writes a row unbounded."""
    register(client, "a@example.com")
    first = login(client, "a@example.com")["refresh_token"]
    _later(db, 30 * 86400 - 10)  # its 30 days are nearly up: 10 s left
    _renewed(client, first)  # the rotation, its answer lost
    _later(db, 20)  # retired 20 s ago, and past its own expiry
    for i in range(RETRIES_PER_TOKEN):
        r = _refresh(client, first, from_ip(client, f"198.51.102.{40 + i}"))
        assert r.status_code == 200, (i, r.text)
    r = _refresh(client, first, from_ip(client, "198.51.102.90"))
    assert r.status_code == 429
    rows = db.execute(text("SELECT count(*) FROM refresh_tokens")).scalar_one()
    assert rows == RETRIES_PER_TOKEN + 2


def test_a_retry_still_works_when_the_sign_ins_renewals_are_used_up(client):
    """Review 2026-12-10: a retry refused until its window closes turns into reuse and signs
    the phone out (ending a safe-return share), so retries never wait on the renewal limits."""
    register(client, "a@example.com")
    token = login(client, "a@example.com")["refresh_token"]
    for _ in range(RENEWALS_PER_SIGN_IN - 1):
        token = _renewed(client, token)
    _renewed(client, token)  # the sign-in's last renewal this hour: its answer lost
    retry = _refresh(client, token)
    assert retry.status_code == 200, retry.text
    kept = retry.json()
    assert client.get("/auth/me", headers=auth_header(kept)).status_code == 200


def test_a_dead_token_is_not_counted_against_its_owner(client):
    """A token signed out (or retired long ago) is counted per IP only: replaying it can't use
    up the student's own renewals and sign their phone out."""
    register(client, "a@example.com")
    old = login(client, "a@example.com")["refresh_token"]
    assert client.post("/auth/logout", json={"refresh_token": old}).status_code == 204
    phone = login(client, "a@example.com")["refresh_token"]
    for i in range(RENEWALS_PER_USER + 5):
        r = _refresh(client, old, from_ip(client, f"198.51.101.{i}"))
        assert r.status_code == 401, (i, r.text)
    assert _renewed(client, phone)


def test_refused_refresh_tokens_are_limited_per_ip_but_live_ones_still_renew(client, clock):
    register(client, "a@example.com")
    live = login(client, "a@example.com")["refresh_token"]
    for i in range(60):  # 60 refused tokens a minute: far more than real apps ever send
        assert _refresh(client, f"not-a-token-{i}").status_code == 401
    r = _refresh(client, "not-a-token-x")
    assert r.status_code == 429
    assert r.json()["detail"] == too_many_message(r)
    assert 0 < int(r.headers["Retry-After"]) <= 60
    # Someone sending junk from the campus IP can't sign everyone else there out.
    assert _refresh(client, live).status_code == 200
    assert _refresh(client, "not-a-token-y", from_ip(client, "198.51.100.30")).status_code == 401
    clock.advance(61)
    assert _refresh(client, "not-a-token-z").status_code == 401


def test_refresh_tokens_are_stored_hashed(client, db):
    register(client, "a@example.com")
    tokens = login(client, "a@example.com")
    stored = db.execute(text("SELECT token_hash FROM refresh_tokens")).scalar_one()
    assert stored == hashlib.sha256(tokens["refresh_token"].encode()).digest()
    assert tokens["refresh_token"].encode() not in stored


def test_refresh_rotates_the_token(client):
    register(client, "a@example.com")
    first = login(client, "a@example.com")
    r = _refresh(client, first["refresh_token"])
    assert r.status_code == 200
    second = r.json()
    assert second["refresh_token"] != first["refresh_token"]
    assert client.get("/auth/me", headers=auth_header(second)).status_code == 200


def test_reusing_a_rotated_refresh_token_revokes_the_whole_family(client):
    """A10: replaying a retired token logs out every holder of that login. Once its successor
    has been used, a retired token is never a retry, however soon it comes back."""
    register(client, "a@example.com")
    first = login(client, "a@example.com")["refresh_token"]
    second = _renewed(client, first)
    third = _renewed(client, second)

    assert _refresh(client, first).status_code == 401  # replay detected
    assert _refresh(client, third).status_code == 401  # family revoked


def test_reuse_does_not_affect_other_logins(client):
    register(client, "a@example.com")
    phone = login(client, "a@example.com")["refresh_token"]
    laptop = login(client, "a@example.com")
    _renewed(client, _renewed(client, phone))
    assert _refresh(client, phone).status_code == 401  # replay on the phone family
    assert _refresh(client, laptop["refresh_token"]).status_code == 200


def _later(db, seconds: int) -> None:
    """As if `seconds` had passed for every refresh token (all their times move back)."""
    db.execute(
        text(
            "UPDATE refresh_tokens SET created_at = created_at - make_interval(secs => :s), "
            "revoked_at = revoked_at - make_interval(secs => :s), "
            "expires_at = expires_at - make_interval(secs => :s), "
            "signed_in_at = signed_in_at - make_interval(secs => :s)"
        ),
        {"s": seconds},
    )
    db.commit()


def test_a_retry_after_a_lost_response_keeps_the_sign_in(client):
    """The phone's refresh reached the server but the answer never came back (a weak signal
    mid-outing), so it sends the same token again. That's a retry, not theft: it must not sign
    the phone out and end the student's location share."""
    register(client, "a@example.com")
    first = login(client, "a@example.com")["refresh_token"]
    lost = _refresh(client, first)
    assert lost.status_code == 200  # rotated, but the phone never saw this answer
    retry = _refresh(client, first)
    assert retry.status_code == 200, retry.text
    kept = retry.json()
    assert kept["refresh_token"] not in (first, lost.json()["refresh_token"])
    assert client.get("/auth/me", headers=auth_header(kept)).status_code == 200
    assert _renewed(client, _renewed(client, kept["refresh_token"]))  # and it keeps renewing


@pytest.mark.parametrize("retries", [1, 2])
def test_after_a_retry_a_lost_answer_never_works(client, retries):
    """The answers a retry replaced never reached their honest owner, so if one turns up,
    someone holds a copy: the whole sign-in ends, the latest retry's token with it."""
    register(client, "a@example.com")
    first = login(client, "a@example.com")["refresh_token"]
    lost = [_renewed(client, first) for _ in range(retries)]  # the rotation, then retries
    kept = _renewed(client, first)
    assert _refresh(client, lost[-1]).status_code == 401
    assert _refresh(client, kept).status_code == 401


def test_a_retry_whose_answer_is_lost_too_can_be_retried_again(client):
    """The same weak signal can lose the retry's answer as well: the phone sends the first
    token a third time, and that is still a retry, not theft."""
    register(client, "a@example.com")
    first = login(client, "a@example.com")["refresh_token"]
    _renewed(client, first)  # the rotation: answer lost
    _renewed(client, first)  # the retry: answer lost too
    again = _refresh(client, first)
    assert again.status_code == 200, again.text
    kept = again.json()
    assert client.get("/auth/me", headers=auth_header(kept)).status_code == 200
    assert _renewed(client, _renewed(client, kept["refresh_token"]))  # and it keeps renewing


def test_once_a_retry_token_is_used_the_first_token_is_reuse(client):
    """The phone got the retry's answer and renewed with it: the first token coming back
    after that is a copy, however soon, and ends the sign-in."""
    register(client, "a@example.com")
    first = login(client, "a@example.com")["refresh_token"]
    _renewed(client, first)
    current = _renewed(client, _renewed(client, first))  # the retry's token, used
    assert _refresh(client, first).status_code == 401
    assert _refresh(client, current).status_code == 401  # the family was revoked


@pytest.mark.parametrize(("seconds", "code"), [(50, 200), (130, 200), (200, 401)])
def test_a_retry_counts_only_within_three_minutes(client, db, seconds, code):
    """The app waits up to two minutes for a refresh's answer (REFRESH_DEADLINE_MS) and tries
    again on its next tick, so a retry can come over two minutes after the rotation. Outside
    the window a retired token coming back is reuse again: the sign-in ends."""
    register(client, "a@example.com")
    first = login(client, "a@example.com")["refresh_token"]
    second = _renewed(client, first)
    _later(db, seconds)
    assert _refresh(client, first).status_code == code
    if code == 401:
        assert _refresh(client, second).status_code == 401  # the family was revoked


def test_the_retry_window_counts_from_the_rotation_not_the_last_retry(client, db):
    """Retries don't stretch the window: it is three minutes from the token's rotation."""
    register(client, "a@example.com")
    first = login(client, "a@example.com")["refresh_token"]
    _renewed(client, first)
    _later(db, 100)
    _renewed(client, first)  # a retry at 100 s
    _later(db, 100)
    assert _refresh(client, first).status_code == 401  # 200 s after the rotation


def test_a_signed_out_token_is_never_a_retry(client):
    """Logout retires a token too, but leaves no successor: presenting it again is refused."""
    register(client, "a@example.com")
    first = login(client, "a@example.com")["refresh_token"]
    assert client.post("/auth/logout", json={"refresh_token": first}).status_code == 204
    assert _refresh(client, first).status_code == 401


def test_expired_refresh_token_rejected(client, db):
    register(client, "a@example.com")
    tokens = login(client, "a@example.com")
    db.execute(text("UPDATE refresh_tokens SET expires_at = now() - interval '1 second'"))
    db.commit()
    assert _refresh(client, tokens["refresh_token"]).status_code == 401


def test_garbage_refresh_token_rejected(client):
    assert _refresh(client, "not-a-real-token").status_code == 401


def test_logout_revokes_the_family(client):
    register(client, "a@example.com")
    first = login(client, "a@example.com")
    second = _refresh(client, first["refresh_token"]).json()
    r = client.post("/auth/logout", json={"refresh_token": second["refresh_token"]})
    assert r.status_code == 204
    assert _refresh(client, second["refresh_token"]).status_code == 401


def test_logout_with_unknown_token_is_harmless(client):
    r = client.post("/auth/logout", json={"refresh_token": "unknown"})
    assert r.status_code == 204


# ---------- ending the app's shares at sign-out (audit run-26) ----------
# The app signs out on the phone after 8 s whatever the server does; a share stop it could not
# send then has no access token left. It sends the share ids with the sign-in's refresh token
# here, just before /auth/logout revokes that token.


def _share(client, headers: dict[str, str], source: str = "app") -> str:
    r = client.post("/sessions", json={"source": source, "duration_minutes": 120}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _status(db, share_id: str) -> str:
    return db.execute(
        text("SELECT status FROM share_sessions WHERE id = :s"), {"s": share_id}
    ).scalar_one()


def _end_app_shares(client, token: str, ids: list[str]):
    return client.post("/auth/logout/app-shares", json={"refresh_token": token, "session_ids": ids})


def test_sign_out_ends_the_app_shares_it_names(client, db):
    register(client, "a@example.com")
    tokens = login(client, "a@example.com")
    headers = auth_header(tokens)
    app_share = _share(client, headers)
    r = _end_app_shares(client, tokens["refresh_token"], [app_share])
    assert r.status_code == 204
    assert _status(db, app_share) == "revoked"  # ended like a stop (which deletes the location)


def test_sign_out_leaves_shares_the_app_did_not_start(client, db):
    register(client, "a@example.com")
    tokens = login(client, "a@example.com")
    manual = _share(client, auth_header(tokens), source="tab_live")
    assert _end_app_shares(client, tokens["refresh_token"], [manual]).status_code == 204
    assert _status(db, manual) == "active"


def test_sign_out_never_ends_someone_elses_share(client, db):
    register(client, "a@example.com")
    register(client, "b@example.com")
    mine = login(client, "a@example.com")
    theirs = _share(client, auth_header(login(client, "b@example.com")))
    assert _end_app_shares(client, mine["refresh_token"], [theirs]).status_code == 204
    assert _status(db, theirs) == "active"


@pytest.mark.parametrize("token", ["unknown", "signed-out"])
def test_ending_app_shares_needs_a_live_sign_in(client, db, token):
    register(client, "a@example.com")
    tokens = login(client, "a@example.com")
    share = _share(client, auth_header(tokens))
    if token == "signed-out":
        client.post("/auth/logout", json={"refresh_token": tokens["refresh_token"]})
        token = tokens["refresh_token"]
    assert _end_app_shares(client, token, [share]).status_code == 204  # says nothing either way
    assert _status(db, share) == "active"


def test_a_token_rotated_during_the_wait_still_ends_the_share(client, db):
    # A refresh may answer the server while the phone has given up waiting: the token the phone
    # kept was retired seconds ago, inside the retry window, and the sign-in is still on.
    register(client, "a@example.com")
    tokens = login(client, "a@example.com")
    share = _share(client, auth_header(tokens))
    assert _refresh(client, tokens["refresh_token"]).status_code == 200
    assert _end_app_shares(client, tokens["refresh_token"], [share]).status_code == 204
    assert _status(db, share) == "revoked"


def test_ending_app_shares_takes_a_bounded_list(client):
    ids = [str(uuid.uuid4()) for _ in range(11)]
    assert _end_app_shares(client, "unknown", ids).status_code == 422
    assert _end_app_shares(client, "unknown", []).status_code == 422
