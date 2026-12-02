"""Argon2 is slow on purpose (tens of milliseconds of CPU). Run on the event loop, every
password check would stall every other request on that worker, so it runs in a thread."""

import asyncio
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest
from argon2 import PasswordHasher
from sqlalchemy import text

from app.api import auth
from app.security import passwords
from app.security.tokens import create_access_token
from app.services import verification
from tests.conftest import FAKE_SECRET
from tests.helpers import PASSWORD, auth_header, last_code, login, make_admin, register, signup
from tests.test_password_reset import forgot, reset, reset_code
from tests.test_student_import import link_token, set_password

NEW = "harbour-lantern-quietly-71"


def _sign_up(client, email: str, password: str = PASSWORD):
    body = {"name": "Maya", "email": email, "password": password}
    return client.post("/auth/register", json=body)


def _verify(client, email: str, password: str):
    body = {"email": email, "code": last_code(client, email), "password": password}
    return client.post("/auth/verify-email", json=body)


class Recording:
    """The real hasher, noting each call made while an event loop is running in this thread."""

    def __init__(self, real) -> None:
        self.real = real
        self.calls: list[tuple[str, bool]] = []

    def _note(self, name: str) -> None:
        try:
            asyncio.get_running_loop()
            on_loop = True
        except RuntimeError:
            on_loop = False
        self.calls.append((name, on_loop))

    def hash(self, password):
        self._note("hash")
        return self.real.hash(password)

    def verify(self, password_hash, password):
        self._note("verify")
        return self.real.verify(password_hash, password)

    def check_needs_rehash(self, password_hash):
        return self.real.check_needs_rehash(password_hash)


@pytest.fixture
def hasher(monkeypatch) -> Recording:
    recording = Recording(passwords._hasher)
    monkeypatch.setattr(passwords, "_hasher", recording)
    return recording


def test_no_password_flow_runs_argon2_on_the_event_loop(client, db, hasher):
    riya, riya_headers = signup(client, "riya@geu.ac.in", "Riya")  # register: hash
    tokens = client.post("/auth/login", json={"email": "riya@geu.ac.in", "password": PASSWORD})
    assert tokens.status_code == 200  # login: verify
    wrong = client.post("/auth/login", json={"email": "nobody@geu.ac.in", "password": PASSWORD})
    assert wrong.status_code == 401  # unknown account: verify against the dummy
    changed = client.post(
        "/auth/change-password",
        json={"current_password": PASSWORD, "password": NEW},
        headers=auth_header(tokens.json()),
    )
    assert changed.status_code == 200, changed.text

    assert forgot(client, "riya@geu.ac.in").status_code == 202
    assert reset(client, "riya@geu.ac.in", reset_code(client, "riya@geu.ac.in")).status_code == 204

    _, admin = signup(client, "office@geu.ac.in", "Office")
    make_admin(db, "office@geu.ac.in")
    uid = client.get("/admin/users", params={"q": "riya"}, headers=admin).json()[0]["id"]
    assert client.post(f"/admin/users/{uid}/password-link", headers=admin).status_code == 200
    assert set_password(client, link_token(client, "riya@geu.ac.in")).status_code == 200

    _, anna = signup(client, "anna@geu.ac.in", "Anna")
    gone = client.post("/auth/delete-account", json={"password": PASSWORD}, headers=anna)
    assert gone.status_code == 204, gone.text

    # Every sign-up compares its password with the one a waiting sign-up held (a dummy hash when
    # there is none, so timing says nothing), then verifying with the password checks it.
    hasher.calls.clear()
    assert _sign_up(client, "maya@geu.ac.in", NEW).status_code == 202
    assert _sign_up(client, "maya@geu.ac.in").status_code == 202
    assert _verify(client, "maya@geu.ac.in", PASSWORD).status_code == 200
    assert [name for name, _ in hasher.calls] == ["hash", "verify", "hash", "verify", "verify"]

    kinds = {name for name, _ in hasher.calls}
    assert kinds == {"hash", "verify"}
    assert [c for c in hasher.calls if c[1]] == [], hasher.calls


class Overlap:
    """A slow stand-in hasher that records how many of its calls ran at the same time."""

    def __init__(self) -> None:
        import threading

        self.lock = threading.Lock()
        self.now = 0
        self.most = 0

    def _run(self) -> None:
        import time

        with self.lock:
            self.now += 1
            self.most = max(self.most, self.now)
        time.sleep(0.05)
        with self.lock:
            self.now -= 1

    def hash(self, password):
        self._run()
        return "h"

    def verify(self, password_hash, password):
        self._run()
        return True


def test_argon2_runs_at_most_a_few_at_once(monkeypatch):
    """Audit run-16: each run takes 64 MiB, and a burst of sign-ins could start one per
    thread-pool thread (up to 32) on a 512 MB instance. A cap keeps memory bounded; the rest
    wait their turn."""
    fake = Overlap()
    monkeypatch.setattr(passwords, "_hasher", fake)

    async def burst() -> None:
        await asyncio.gather(
            *(passwords.verify_password_async("x", "p") for _ in range(8)),
            *(passwords.hash_password_async("p") for _ in range(4)),
        )

    asyncio.run(burst())
    assert 1 <= fake.most <= passwords.MAX_AT_ONCE == 2


class Held:
    """A stand-in hasher whose verify waits for the test to open the gate."""

    def __init__(self) -> None:
        self.gate = threading.Event()
        self.lock = threading.Lock()
        self.started = 0

    def verify(self, password_hash, password):
        with self.lock:
            self.started += 1
        assert self.gate.wait(30)
        return True


def test_argon2_runs_waiting_their_turn_hold_no_shared_thread(monkeypatch):
    """Audit run-17 L2: runs waiting for their turn waited inside the default thread pool
    (asyncio.to_thread), which email sends and DNS lookups share, so a burst of sign-ins could
    hold every one of its threads. They now wait as queued work for Argon2's own threads."""
    fake = Held()
    monkeypatch.setattr(passwords, "_hasher", fake)

    async def burst() -> None:
        shared = ThreadPoolExecutor(max_workers=2)
        asyncio.get_running_loop().set_default_executor(shared)
        runs = [asyncio.ensure_future(passwords.verify_password_async("x", "p")) for _ in range(6)]
        try:
            async with asyncio.timeout(10):
                while fake.started < passwords.MAX_AT_ONCE:
                    await asyncio.sleep(0.01)
            # Two runs going and four waiting: the shared pool still has its threads.
            assert await asyncio.wait_for(asyncio.to_thread(lambda: "free"), 5) == "free"
        finally:
            fake.gate.set()
        await asyncio.gather(*runs)

    asyncio.run(burst())
    assert fake.started == 6


class Gated:
    """The real hasher, holding one kind of run (hash or verify) until the gate opens."""

    def __init__(self, real, hold: str) -> None:
        self.real, self.hold = real, hold
        self.gate = threading.Event()

    def _wait(self, kind: str) -> None:
        if kind == self.hold:
            assert self.gate.wait(30)

    def hash(self, password):
        self._wait("hash")
        return self.real.hash(password)

    def verify(self, password_hash, password):
        self._wait("verify")
        return self.real.verify(password_hash, password)

    def check_needs_rehash(self, password_hash):
        return self.real.check_needs_rehash(password_hash)


def _while_waiting(
    client, monkeypatch, module, name: str, hold: str, requests: list, meanwhile=None
):
    """Sends the requests (path, json, headers) together. Once every one is waiting for Argon2
    (has called module.name), notes how many connections the request pool has handed out (the
    rate limiter has a pool of its own), awaits meanwhile(async client) if given (another
    request landing while they wait), then lets Argon2 run. Returns (that count, responses)."""
    gated = Gated(passwords._hasher, hold)
    monkeypatch.setattr(passwords, "_hasher", gated)
    real = getattr(module, name)
    waiting = 0

    async def counted(*args):
        nonlocal waiting
        waiting += 1
        return await real(*args)

    monkeypatch.setattr(module, name, counted)
    pool = client.app.state.sessionmaker.kw["bind"].pool

    async def send():
        transport = httpx.ASGITransport(app=client.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
            tasks = [
                asyncio.create_task(ac.post(path, json=body, headers=headers))
                for path, body, headers in requests
            ]
            try:
                async with asyncio.timeout(30):
                    while waiting < len(tasks):
                        await asyncio.sleep(0.01)
                held = pool.checkedout()
                if meanwhile is not None:
                    await meanwhile(ac)
            finally:
                gated.gate.set()
            return held, await asyncio.gather(*tasks)

    return client.portal.call(send)


def test_sign_ins_waiting_for_argon2_hold_no_database_connection(client, monkeypatch):
    """Audit run-17 L2: a sign-in kept its request's transaction (a pooled connection) open
    while its password check waited for Argon2, which runs two at a time: a campus rush could
    hold the whole request pool (8) and stall every other request. The lookup is ended first."""
    register(client, "riya@geu.ac.in")
    register(client, "anna@geu.ac.in")
    riya = {"email": "riya@geu.ac.in", "password": PASSWORD}
    anna = {"email": "anna@geu.ac.in", "password": PASSWORD}
    wrong = {"email": "anna@geu.ac.in", "password": "not-the-password-17"}
    nobody = {"email": "nobody@geu.ac.in", "password": PASSWORD}
    held, responses = _while_waiting(
        client,
        monkeypatch,
        auth,
        "verify_password_async",
        "verify",
        [("/auth/login", b, None) for b in (riya, riya, anna, wrong, nobody, nobody)],
    )
    assert held == 0
    assert sorted(r.status_code for r in responses) == [200, 200, 200, 401, 401, 401]


def test_sign_ups_waiting_for_argon2_hold_no_database_connection(client, monkeypatch):
    bodies = [{"name": "Riya", "email": f"s{i}@geu.ac.in", "password": PASSWORD} for i in range(4)]
    held, responses = _while_waiting(
        client,
        monkeypatch,
        verification,
        "hash_password_async",
        "hash",
        [("/auth/register", b, None) for b in bodies],
    )
    assert held == 0
    assert [r.status_code for r in responses] == [202] * 4


def test_sign_ups_registered_again_hold_no_connection_while_comparing_passwords(
    client, monkeypatch
):
    """Registering over a live sign-up compares the new password with the one it held (Argon2):
    the read that found it is ended first. Each register hashes before it compares, on the
    same pool: more requests than MAX_AT_ONCE could have their gated comparisons fill the pool
    before a later request's hash runs, and that request would never reach the gate."""
    count = passwords.MAX_AT_ONCE
    for i in range(count):
        assert _sign_up(client, f"s{i}@geu.ac.in", NEW).status_code == 202
    held, responses = _while_waiting(
        client,
        monkeypatch,
        verification,
        "verify_password_async",
        "verify",
        [
            (
                "/auth/register",
                {"name": "Maya", "email": f"s{i}@geu.ac.in", "password": PASSWORD},
                None,
            )
            for i in range(count)
        ],
    )
    assert held == 0
    assert [r.status_code for r in responses] == [202] * count


def _other(code: str) -> str:
    return f"{(int(code) + 1) % 10**6:06d}"


def _use_up_open_tries(client, email: str, code: str) -> None:
    """Spends the code's 5 open tries on wrong codes: what follows is in the password tier."""
    for i in range(5):
        r = client.post("/auth/verify-email", json={"email": email, "code": _other(code)})
        assert r.status_code == 400, i


def test_verifying_with_a_password_holds_no_connection_while_argon2_waits(client, monkeypatch):
    """A right code checks the password in the open tier; after the open tries every request
    that sends a password checks it (on a dummy hash when there is no sign-up). Each of these
    runs one Argon2 check, so three gated requests can't fill the pool (MAX_AT_ONCE threads)
    with requests that still need a second run (9a404df)."""
    for email in ("riya@geu.ac.in", "anna@geu.ac.in"):
        assert _sign_up(client, email).status_code == 202
    right = {"email": "riya@geu.ac.in", "code": last_code(client, "riya@geu.ac.in")}
    wrong = {"email": "anna@geu.ac.in", "code": last_code(client, "anna@geu.ac.in")}
    nobody = {"email": "nobody@geu.ac.in", "code": "123456"}
    for body in (wrong, nobody):
        _use_up_open_tries(client, body["email"], body["code"])
    held, responses = _while_waiting(
        client,
        monkeypatch,
        verification,
        "verify_password_async",
        "verify",
        [
            ("/auth/verify-email", {**right, "password": PASSWORD}, None),
            ("/auth/verify-email", {**wrong, "password": NEW}, None),
            ("/auth/verify-email", {**nobody, "password": PASSWORD}, None),
        ],
    )
    assert held == 0
    assert [r.status_code for r in responses] == [200, 400, 400]


_CHANGES = {
    "password": "UPDATE pending_registrations SET password_hash = :v WHERE email = :e",
    "code": "UPDATE pending_registrations SET code_hash = :v WHERE email = :e",
    "expiry": "UPDATE pending_registrations SET created_at = now() - interval '1 hour', "
    "expires_at = now() - interval '1 second' WHERE email = :e",
}


@pytest.mark.parametrize("tier", ["open", "password"])
@pytest.mark.parametrize("change", list(_CHANGES))
def test_a_sign_up_that_changed_while_a_verify_waits_for_argon2_is_not_the_one_checked(
    client, db, monkeypatch, tier, change
):
    """The verify checks the password with no transaction open, so the sign-up is read again,
    locked, after the check: one whose password, code or expiry changed meanwhile fails like a
    stale code (no try counted), and never becomes an account with a password nobody checked.
    (Only a new sign-up changes the password, and it also changes the code; each update below
    changes one thing, so only that guard stands between the request and an account.)"""
    assert _sign_up(client, "riya@geu.ac.in").status_code == 202
    code = last_code(client, "riya@geu.ac.in")
    if tier == "password":
        _use_up_open_tries(client, "riya@geu.ac.in", code)
    value = {
        "password": passwords.hash_password(NEW),
        "code": verification._hash(FAKE_SECRET[::-1], "riya@geu.ac.in", _other(code)),
        "expiry": None,
    }[change]

    async def replaced(_ac) -> None:
        db.execute(text(_CHANGES[change]), {"v": value, "e": "riya@geu.ac.in"})
        db.commit()

    body = {"email": "riya@geu.ac.in", "code": code, "password": PASSWORD}
    _, [r] = _while_waiting(
        client,
        monkeypatch,
        verification,
        "verify_password_async",
        "verify",
        [("/auth/verify-email", body, None)],
        replaced,
    )
    assert r.status_code == 400, r.text
    assert r.json()["detail"] == "Invalid or expired code"
    assert not _account_exists(db, "riya@geu.ac.in")
    attempts = db.execute(text("SELECT attempts FROM pending_registrations")).scalar_one()
    db.commit()
    assert attempts == 0


def _register_while(client, monkeypatch, meanwhile):
    """Registers riya@ with NEW (someone else's password), landing `meanwhile` while that
    register compares passwords (Argon2), after it read the sign-up it would replace."""
    body = {"name": "Not Riya", "email": "riya@geu.ac.in", "password": NEW}
    _, [r] = _while_waiting(
        client,
        monkeypatch,
        verification,
        "verify_password_async",
        "verify",
        [("/auth/register", body, None)],
        meanwhile,
    )
    assert r.status_code == 202, r.text
    code = last_code(client, "riya@geu.ac.in")
    return client.post("/auth/verify-email", json={"email": "riya@geu.ac.in", "code": code})


def test_a_sign_up_that_changed_while_a_register_compared_passwords_is_marked(
    client, db, monkeypatch
):
    """The register compared its password with a sign-up that was replaced meanwhile (here by
    Riya signing up again: same password, a new hash). It can't know whether its password
    differs from the one it replaces, so the sign-up is marked: the code alone can't finish it."""
    assert _sign_up(client, "riya@geu.ac.in").status_code == 202
    again = passwords.hash_password(PASSWORD)

    async def riya_again(_ac) -> None:
        db.execute(
            text("UPDATE pending_registrations SET password_hash = :h WHERE email = :e"),
            {"h": again, "e": "riya@geu.ac.in"},
        )
        db.commit()

    r = _register_while(client, monkeypatch, riya_again)
    assert r.status_code == 409, r.text
    assert not _account_exists(db, "riya@geu.ac.in")


def test_a_sign_up_that_appeared_while_a_register_compared_passwords_is_marked(
    client, db, monkeypatch
):
    """The register found no sign-up, and Riya's appeared while it ran Argon2: it replaces
    hers without knowing her password, so the sign-up is marked."""
    mine = passwords.hash_password(PASSWORD)

    async def riya_meanwhile(_ac) -> None:
        db.execute(
            text(
                "INSERT INTO pending_registrations (email, name, password_hash, code_hash, "
                "expires_at) VALUES (:e, 'Riya', :h, sha256('x'::bytea), "
                "now() + interval '15 minutes')"
            ),
            {"h": mine, "e": "riya@geu.ac.in"},
        )
        db.commit()

    r = _register_while(client, monkeypatch, riya_meanwhile)
    assert r.status_code == 409, r.text
    assert not _account_exists(db, "riya@geu.ac.in")


def test_a_rehash_at_sign_in_holds_no_lock_or_connection(client, db, monkeypatch):
    """A stored hash made with older parameters is replaced at sign-in. That new hash used to be
    made inside the account's row lock (SELECT ... FOR UPDATE), holding the lock and a
    connection while it waited for Argon2; it is made before the lock now."""
    register(client, "riya@geu.ac.in")
    old = PasswordHasher(time_cost=1, memory_cost=8192, parallelism=1).hash(PASSWORD)
    assert passwords.needs_rehash(old)
    db.execute(
        text("UPDATE users SET password_hash = :h WHERE email = 'riya@geu.ac.in'"), {"h": old}
    )
    db.commit()
    held, [r] = _while_waiting(
        client,
        monkeypatch,
        auth,
        "hash_password_async",
        "hash",
        [("/auth/login", {"email": "riya@geu.ac.in", "password": PASSWORD}, None)],
    )
    assert r.status_code == 200, r.text
    assert held == 0
    new = db.execute(text("SELECT password_hash FROM users WHERE email = 'riya@geu.ac.in'"))
    stored = new.scalar_one()
    db.commit()
    assert stored != old and not passwords.needs_rehash(stored)


REFUSED = {  # an account that may not sign in, with a hash made with older parameters
    "turned off": "UPDATE users SET password_hash = :h, deactivated_at = now()",
    "not verified": "UPDATE users SET password_hash = :h, email_verified_at = NULL",
}


@pytest.mark.parametrize("state", REFUSED)
def test_a_refused_sign_in_makes_no_new_hash(client, db, hasher, state):
    """The new hash is made before the row lock, so it must not be made for a sign-in that is
    then refused: it is never saved, and the account would pay a second Argon2 run (64 MiB) on
    every right-password try."""
    register(client, "riya@geu.ac.in")
    old = PasswordHasher(time_cost=1, memory_cost=8192, parallelism=1).hash(PASSWORD)
    db.execute(text(REFUSED[state] + " WHERE email = :e"), {"h": old, "e": "riya@geu.ac.in"})
    db.commit()
    hasher.calls.clear()
    r = client.post("/auth/login", json={"email": "riya@geu.ac.in", "password": PASSWORD})
    assert r.status_code == 403, r.text
    assert [name for name, _ in hasher.calls] == ["verify"]


def _reset_meanwhile(client, email: str, responses: list):
    """A password reset, code already sent, that lands while a request waits for Argon2."""
    assert forgot(client, email).status_code == 202
    code = reset_code(client, email)

    async def land(ac) -> None:
        body = {"email": email, "code": code, "password": NEW}
        responses.append(await ac.post("/auth/reset-password", json=body))

    return land


def test_a_reset_that_lands_while_a_sign_in_waits_for_argon2_wins(client, db, monkeypatch):
    """The sign-in ends its transaction before the password check (audit run-17 L2), so the
    account is read again, locked, after it: a reset that finishes meanwhile changed the hash
    and signed out every device, and the sign-in checked the old password, so it gets no token."""
    register(client, "riya@geu.ac.in")
    landed: list = []
    held, [r] = _while_waiting(
        client,
        monkeypatch,
        auth,
        "verify_password_async",
        "verify",
        [("/auth/login", {"email": "riya@geu.ac.in", "password": PASSWORD}, None)],
        _reset_meanwhile(client, "riya@geu.ac.in", landed),
    )
    assert [x.status_code for x in landed] == [204]
    assert r.status_code == 401, r.text
    live = db.execute(
        text(
            "SELECT count(*) FROM refresh_tokens t JOIN users u ON u.id = t.user_id"
            " WHERE u.email = 'riya@geu.ac.in' AND t.revoked_at IS NULL"
        )
    ).scalar_one()
    db.commit()
    assert live == 0


def _account_exists(db, email: str) -> bool:
    found = db.execute(text("SELECT count(*) FROM users WHERE email = :e"), {"e": email})
    count = found.scalar_one()
    db.commit()
    return count == 1


def test_a_reset_that_lands_while_a_deletion_waits_for_argon2_stops_it(client, db, monkeypatch):
    """Deleting checks the password with no transaction open, so the account is read again
    after the check: a reset that landed meanwhile replaced the password that was checked."""
    _, riya = signup(client, "riya@geu.ac.in", "Riya")
    _delete_while_a_reset_lands(client, db, monkeypatch, riya)


def test_a_reset_stops_a_waiting_deletion_from_a_sign_in_without_a_device_id(
    client, db, monkeypatch
):
    """An access token from before devices had ids names no sign-in, so nothing says it was
    signed out: the changed password is all that stops the deletion."""
    user = register(client, "riya@geu.ac.in", "Riya")
    legacy = create_access_token(uuid.UUID(user["id"]), FAKE_SECRET)
    _delete_while_a_reset_lands(client, db, monkeypatch, {"Authorization": f"Bearer {legacy}"})


def _delete_while_a_reset_lands(client, db, monkeypatch, headers: dict) -> None:
    landed: list = []
    _, [r] = _while_waiting(
        client,
        monkeypatch,
        auth,
        "verify_password_async",
        "verify",
        [("/auth/delete-account", {"password": PASSWORD}, headers)],
        _reset_meanwhile(client, "riya@geu.ac.in", landed),
    )
    assert [x.status_code for x in landed] == [204]
    assert r.status_code == 403, r.text
    assert r.json()["detail"] == "That password isn't right"
    assert _account_exists(db, "riya@geu.ac.in")


def test_a_sign_out_that_lands_while_a_deletion_waits_for_argon2_stops_it(client, db, monkeypatch):
    """Likewise a lost phone signed out from another device while its deletion was waiting:
    the sign-in asking for it is no longer live, so nothing is deleted."""
    _, lost = signup(client, "riya@geu.ac.in", "Riya")
    other = auth_header(login(client, "riya@geu.ac.in"))
    landed: list = []

    async def sign_out_the_lost_phone(ac) -> None:
        landed.append(await ac.post("/auth/devices/sign-out-others", headers=other))

    _, [r] = _while_waiting(
        client,
        monkeypatch,
        auth,
        "verify_password_async",
        "verify",
        [("/auth/delete-account", {"password": PASSWORD}, lost)],
        sign_out_the_lost_phone,
    )
    assert [x.status_code for x in landed] == [200]
    assert r.status_code == 401, r.text
    assert _account_exists(db, "riya@geu.ac.in")


def test_deleting_an_account_holds_no_database_connection_while_argon2_waits(client, monkeypatch):
    """The same for the password check before an account is deleted (the signed-in user was read
    in the request's transaction)."""
    _, riya = signup(client, "riya@geu.ac.in", "Riya")
    _, anna = signup(client, "anna@geu.ac.in", "Anna")
    held, responses = _while_waiting(
        client,
        monkeypatch,
        auth,
        "verify_password_async",
        "verify",
        [
            ("/auth/delete-account", {"password": PASSWORD}, riya),
            ("/auth/delete-account", {"password": "not-the-password-17"}, anna),
        ],
    )
    assert held == 0
    assert [r.status_code for r in responses] == [204, 403]
