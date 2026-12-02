"""Postgres-backed rate limiter: shared across instances, atomic under concurrency."""

import asyncio
import hashlib
import hmac
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.jobs.expiry import sweep
from app.security.rate_limit import Limit, RateLimited, RateLimiter
from tests.conftest import FAKE_SECRET, FakeClock
from tests.helpers import PASSWORD

PEPPER = FAKE_SECRET[::-1]
FIVE_PER_MINUTE = Limit(max_hits=5, window_seconds=60)


@pytest.fixture
def make_limiter(client):
    def _make(clock=None) -> RateLimiter:
        kwargs = {"clock": clock} if clock else {}
        return RateLimiter(client.app.state.sessionmaker, PEPPER, **kwargs)

    return _make


def run(client, coro_fn, *args):
    return client.portal.call(coro_fn, *args)


def test_concurrent_hits_cannot_exceed_the_limit(client, make_limiter):
    limiter = make_limiter()

    async def burst() -> int:
        async def one() -> bool:
            try:
                await limiter.hit("t", "same-key", FIVE_PER_MINUTE)
                return True
            except RateLimited:
                return False

        return sum(await asyncio.gather(*(one() for _ in range(20))))

    assert run(client, burst) == 5


def test_limits_are_shared_between_instances(client, make_limiter):
    """Two limiter objects stand in for two API servers using the same database."""
    server_a, server_b = make_limiter(), make_limiter()
    for _ in range(3):
        run(client, server_a.hit, "t", "k", FIVE_PER_MINUTE)
    for _ in range(2):
        run(client, server_b.hit, "t", "k", FIVE_PER_MINUTE)
    with pytest.raises(RateLimited):
        run(client, server_a.hit, "t", "k", FIVE_PER_MINUTE)


def test_window_slides_and_retry_after_is_accurate(client, make_limiter):
    clock = FakeClock()
    limiter = make_limiter(clock)
    for _ in range(5):
        run(client, limiter.hit, "t", "k", FIVE_PER_MINUTE)
        clock.advance(10)  # hits at 0, 10, 20, 30, 40 s; now = 50 s
    with pytest.raises(RateLimited) as exc:
        run(client, limiter.hit, "t", "k", FIVE_PER_MINUTE)
    assert exc.value.retry_after == 10  # the hit at 0 s leaves the window at 60 s

    clock.advance(11)
    run(client, limiter.hit, "t", "k", FIVE_PER_MINUTE)  # oldest slid out


def test_scopes_and_keys_are_independent(client, make_limiter):
    limiter = make_limiter()
    for _ in range(5):
        run(client, limiter.hit, "login", "riya@geu.ac.in", FIVE_PER_MINUTE)
    run(client, limiter.hit, "login", "arjun@geu.ac.in", FIVE_PER_MINUTE)
    run(client, limiter.hit, "resend", "riya@geu.ac.in", FIVE_PER_MINUTE)


def test_record_counts_failures_without_raising_and_reset_clears(client, make_limiter):
    limiter = make_limiter()
    for _ in range(7):
        run(client, limiter.record, "t", "k")  # never raises, even past the limit
    with pytest.raises(RateLimited):
        run(client, limiter.check, "t", "k", FIVE_PER_MINUTE)
    run(client, limiter.reset, "t", "k")
    run(client, limiter.check, "t", "k", FIVE_PER_MINUTE)


def test_keys_are_stored_only_as_hmac(client, make_limiter, db):
    run(client, make_limiter().hit, "login", "riya@geu.ac.in", FIVE_PER_MINUTE)
    scope, key_hash = db.execute(text("SELECT scope, key_hash FROM rate_limit_hits")).one()
    assert scope == "login"
    expected = hmac.new(PEPPER.encode(), b"login:riya@geu.ac.in", hashlib.sha256).digest()
    assert key_hash == expected
    assert b"riya" not in key_hash


THREE_KEYS = Limit(max_hits=3, window_seconds=60)


def test_a_distinct_limit_counts_keys_not_hits(client, make_limiter):
    clock = FakeClock()
    limiter = make_limiter(clock)
    for key in ("a", "a", "b", "a", "c"):  # a at 0, 10, 30 s; b at 20 s; c at 40 s
        run(client, limiter.hit_distinct, "t", key, THREE_KEYS)
        clock.advance(10)
    with pytest.raises(RateLimited) as exc:  # now 50 s: a 4th key is over
        run(client, limiter.hit_distinct, "t", "d", THREE_KEYS)
    assert exc.value.retry_after == 30  # b's only hit (20 s) leaves the window first, at 80 s
    run(client, limiter.hit_distinct, "t", "b", THREE_KEYS)  # a key already counted: allowed
    run(client, limiter.reset, "t", "a")  # a key taken back frees its place
    run(client, limiter.hit_distinct, "t", "d", THREE_KEYS)
    with pytest.raises(RateLimited):
        run(client, limiter.hit_distinct, "t", "e", THREE_KEYS)
    clock.advance(61)  # every hit has left the window
    run(client, limiter.hit_distinct, "t", "e", THREE_KEYS)


def test_a_distinct_check_answers_as_a_hit_would_and_records_nothing(client, make_limiter):
    clock = FakeClock()
    limiter = make_limiter(clock)
    for key in ("a", "b", "c"):  # at 0, 10, 20 s
        run(client, limiter.hit_distinct, "t", key, THREE_KEYS)
        clock.advance(10)
    run(client, limiter.check_distinct, "t", "a", THREE_KEYS)  # counted already: would pass
    with pytest.raises(RateLimited) as exc:  # now 30 s: a 4th key would be over
        run(client, limiter.check_distinct, "t", "d", THREE_KEYS)
    assert exc.value.retry_after == 30  # a (0 s) leaves the window at 60 s
    one_key = Limit(max_hits=1, window_seconds=60)
    for _ in range(3):  # passing checks count nothing
        run(client, limiter.check_distinct, "u", "x", one_key)
    run(client, limiter.hit_distinct, "u", "y", one_key)


FOUR_HITS = Limit(max_hits=4, window_seconds=60)


def test_a_distinct_limit_can_also_cap_every_hit_in_the_scope(client, make_limiter):
    """The total bounds hits on keys already counted too: three keys may not take 100 hits."""
    clock = FakeClock()
    limiter = make_limiter(clock)
    for key in ("a", "a", "b", "a"):  # at 0, 10, 20, 30 s: two keys, four hits
        run(client, limiter.hit_distinct, "t", key, THREE_KEYS, FOUR_HITS)
        clock.advance(10)
    for key in ("a", "c"):  # now 40 s: a counted key and a new one are both over the total
        with pytest.raises(RateLimited) as exc:
            run(client, limiter.hit_distinct, "t", key, THREE_KEYS, FOUR_HITS)
        assert exc.value.retry_after == 20  # the oldest hit (0 s) leaves the window at 60 s
    run(client, limiter.reset, "t", "b")  # a key taken back gives back every hit it had
    run(client, limiter.hit_distinct, "t", "c", THREE_KEYS, FOUR_HITS)
    with pytest.raises(RateLimited):
        run(client, limiter.hit_distinct, "t", "a", THREE_KEYS, FOUR_HITS)
    clock.advance(21)  # 61 s: the hit at 0 s has left
    run(client, limiter.hit_distinct, "t", "a", THREE_KEYS, FOUR_HITS)


def test_concurrent_hits_cannot_exceed_a_distinct_limits_total(client, make_limiter):
    limiter = make_limiter()

    async def burst() -> int:
        async def one() -> bool:
            try:
                await limiter.hit_distinct("t", "same-key", THREE_KEYS, FOUR_HITS)
                return True
            except RateLimited:
                return False

        return sum(await asyncio.gather(*(one() for _ in range(20))))

    assert run(client, burst) == 4


def test_concurrent_new_keys_cannot_exceed_a_distinct_limit(client, make_limiter):
    limiter = make_limiter()

    async def burst() -> int:
        async def one(i: int) -> bool:
            try:
                await limiter.hit_distinct("t", f"key-{i}", THREE_KEYS)
                return True
            except RateLimited:
                return False

        return sum(await asyncio.gather(*(one(i) for i in range(20))))

    assert run(client, burst) == 3


def test_a_scope_for_a_value_never_stores_the_value(client, make_limiter):
    limiter, other = make_limiter(), RateLimiter(client.app.state.sessionmaker, "another pepper")
    scope = limiter.scope_for("login:ip", "203.0.113.7")
    tag = hmac.new(PEPPER.encode(), b"login:ip:203.0.113.7", hashlib.sha256).hexdigest()
    assert scope == "login:ip:" + tag[:23]  # only an HMAC tag, filling the column's 32 chars
    assert scope != limiter.scope_for("login:ip", "203.0.113.8")
    assert scope != other.scope_for("login:ip", "203.0.113.7")  # keyed by the pepper


def test_sweep_deletes_old_hits(client, make_limiter, db):
    clock = FakeClock()
    clock.advance(-timedelta(days=2).total_seconds())
    run(client, make_limiter(clock).hit, "t", "old", FIVE_PER_MINUTE)
    run(client, make_limiter().hit, "t", "new", FIVE_PER_MINUTE)

    result = run(client, sweep, client.app.state.sessionmaker, client.app.state.hub)
    assert result.deleted_rate_limit_hits == 1
    assert db.execute(text("SELECT count(*) FROM rate_limit_hits")).scalar_one() == 1


def test_login_lockout_survives_an_api_restart(client, clock):
    """Limits live in the database, so a new limiter (e.g. after a restart) still enforces them."""
    from tests.helpers import register

    register(client, "riya@geu.ac.in")
    for _ in range(5):
        client.post("/auth/login", json={"email": "riya@geu.ac.in", "password": "wrong-pass-1"})
    client.app.state.limiter = RateLimiter(
        client.app.state.sessionmaker, PEPPER, clock=clock
    )  # "restarted" server
    r = client.post("/auth/login", json={"email": "riya@geu.ac.in", "password": "wrong-pass-1"})
    assert r.status_code == 429


def test_a_limit_never_waits_for_a_second_connection_from_the_request_pool(
    client, db, settings, monkeypatch
):
    """Hold-and-wait (audit, wave 5): a request's session holds its pooled connection while the
    limiter counts the hit. If the limiter drew from the same pool, a full pool would leave
    every such request waiting on the others until each timed out. With one connection per
    pool, a search and a sign-in (which counts under the account's row lock) must still work."""
    from sqlalchemy.ext.asyncio import create_async_engine

    import app.main
    from app.email import MemoryMailer
    from app.main import create_app
    from tests.helpers import make_admin, signup

    _, admin = signup(client, "office@geu.ac.in", "Office")
    make_admin(db, "office@geu.ac.in")

    def one_connection(url: str, **_: object):
        return create_async_engine(url, pool_size=1, max_overflow=0, pool_timeout=2)

    monkeypatch.setattr(app.main, "make_engine", one_connection)
    tiny = create_app(settings, start_jobs=False)
    tiny.state.mailer = MemoryMailer()
    with TestClient(
        tiny,
        raise_server_exceptions=False,
        backend_options={"loop_factory": asyncio.SelectorEventLoop},
    ) as c:
        r = c.get("/admin/users", params={"q": "office"}, headers=admin)
        assert r.status_code == 200, r.text
        login = {"email": "office@geu.ac.in", "password": PASSWORD}
        assert c.post("/auth/login", json=login).status_code == 200
