import asyncio
import os
import re
import time
from collections import Counter
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from argon2 import PasswordHasher
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import Connection, Engine, create_engine, make_url, text
from sqlalchemy.pool import NullPool

from app.config import Settings, TestDbSettings
from app.email import MemoryMailer
from app.main import create_app
from app.models import Base
from app.security import passwords
from app.security.breached import MemoryBreachChecker
from app.security.rate_limit import RateLimiter
from app.services.rules import IST

BACKEND = Path(__file__).resolve().parents[1]
FAKE_SECRET = "t3st-only-" + "x7Kq9Zp2" * 5

# The app's own hasher uses RFC 9106's parameters (slow on purpose, ~70 ms a hash). Tests use the
# cheapest Argon2id parameters instead: hashing took about a fifth of the suite's time, and the
# hashes are still real Argon2id. Tests about the parameters themselves (the dummy hash that
# equalises login timing) are marked real_argon2 and keep the app's hasher.
CHEAP_HASHER = PasswordHasher(time_cost=1, memory_cost=8, parallelism=1)


@pytest.fixture(autouse=True)
def cheap_argon2(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> None:
    if request.node.get_closest_marker("real_argon2") is None:
        monkeypatch.setattr(passwords, "_hasher", CHEAP_HASHER)


def parse_shard(value: str) -> tuple[int, int]:
    """PYTEST_SHARD="k/n" (1-based, as CI's matrix writes it) -> (k - 1, n)."""
    match = re.fullmatch(r"([0-9]+)/([0-9]+)", value)
    if not match:
        raise ValueError(f"PYTEST_SHARD must look like 1/2, not {value!r}")
    k, n = int(match[1]), int(match[2])
    if not 1 <= k <= n:
        raise ValueError(f"PYTEST_SHARD {value!r} names no shard")
    return k - 1, n


def shard_files(counts: dict[str, int], n: int) -> list[set[str]]:
    """Splits test files into n shards with about the same number of tests each: the biggest
    file first, each into the shard with the fewest tests so far. The result depends only on the
    files and their counts, so every xdist worker of a job picks the same files."""
    shards: list[set[str]] = [set() for _ in range(n)]
    sizes = [0] * n
    for name in sorted(counts, key=lambda f: (-counts[f], f)):
        smallest = min(range(n), key=lambda i: (sizes[i], i))
        shards[smallest].add(name)
        sizes[smallest] += counts[name]
    return shards


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    """With PYTEST_SHARD="k/n" (CI's backend matrix), keep only shard k's test files."""
    value = os.environ.get("PYTEST_SHARD")
    if not value:
        return
    index, n = parse_shard(value)
    files = [item.nodeid.split("::", 1)[0] for item in items]
    keep = shard_files(Counter(files), n)[index]
    kept = [item for item, file in zip(items, files, strict=True) if file in keep]
    dropped = [item for item, file in zip(items, files, strict=True) if file not in keep]
    config.hook.pytest_deselected(items=dropped)
    items[:] = kept


def pytest_runtest_logreport(report: pytest.TestReport) -> None:
    """On GitHub Actions, each failure also becomes a check annotation: the job log needs a
    sign-in, annotations don't. Only test data and the CI-only database appear in them."""
    if not os.environ.get("GITHUB_ACTIONS") or not report.failed:
        return
    path, line, _ = report.location
    tail = "\n".join(report.longreprtext.splitlines()[-40:])[-3000:]
    message = tail.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
    title = report.nodeid.replace("%", "%25").replace(":", "%3A").replace(",", "%2C")
    print(f"\n::error file=backend/{path},line={(line or 0) + 1},title={title}::{message}")


def alembic_config(url: str) -> Config:
    cfg = Config(str(BACKEND / "alembic.ini"))
    cfg.attributes["url"] = url
    return cfg


def worker_db_url(url: str, worker_id: str) -> str:
    """The database one pytest-xdist worker has to itself: `outing_test` becomes
    `outing_gw0_test` for worker gw0. Still ends in `_test`, as TestDbSettings requires. A run
    without `-n` has the single worker "master" and uses the URL as it is."""
    if worker_id == "master":
        return url
    parsed = make_url(url)
    name = f"{(parsed.database or '').removesuffix('_test')}_{worker_id}_test"
    return parsed.set(database=name).render_as_string(hide_password=False)


def create_database_if_missing(base_url: str, url: str) -> None:
    """Creates `url`'s database from a connection to `base_url`'s (CREATE DATABASE runs outside a
    transaction, hence AUTOCOMMIT). The role needs CREATEDB; CI's is the superuser."""
    name = make_url(url).database or ""
    if not re.fullmatch(r"\w+_test", name):
        pytest.fail(f"Not creating a database named {name!r}.", pytrace=False)
    admin = create_engine(base_url, poolclass=NullPool, isolation_level="AUTOCOMMIT")
    try:
        with admin.connect() as conn:
            found = conn.execute(text("SELECT 1 FROM pg_database WHERE datname = :n"), {"n": name})
            if found.first() is None:
                conn.execute(text(f'CREATE DATABASE "{name}"'))
    finally:
        admin.dispose()


@pytest.fixture(scope="session")
def test_db_url(worker_id: str) -> str:
    """TEST_DATABASE_URL, or under `pytest -n` this worker's own database beside it: each worker
    drops and rebuilds its schema and truncates its tables, so they cannot share one."""
    try:
        settings = TestDbSettings(_env_file=BACKEND / ".env")  # type: ignore[call-arg]
    except ValidationError as e:
        reasons = "; ".join(err["msg"] for err in e.errors(include_input=False))
        pytest.fail(f"TEST_DATABASE_URL missing or unsafe: {reasons}", pytrace=False)
    base_url = settings.test_database_url.get_secret_value()
    url = worker_db_url(base_url, worker_id)
    if url != base_url:
        create_database_if_missing(base_url, url)
    return url


@pytest.fixture(scope="session")
def migrated_engine(test_db_url: str) -> Engine:
    """Fresh schema built by running the real migrations (so migrations are tested too)."""
    engine = create_engine(test_db_url, poolclass=NullPool)
    with engine.begin() as conn:
        conn.execute(text("DROP SCHEMA public CASCADE"))
        conn.execute(text("CREATE SCHEMA public"))
    command.upgrade(alembic_config(test_db_url), "head")
    yield engine
    engine.dispose()


OPEN_RULES = "Test rules (always open)"
# The open rules close at 23:59 IST and a tap-out needs a minute ahead (rules.MIN_AHEAD), so
# check-outs are refused from 23:58 IST. A test starting this close to midnight waits for the
# new day instead: the closing minute, plus a minute for the test itself to run.
DAY_END_MARGIN = timedelta(minutes=3)


def wait_out_day_end(
    now: Callable[[], datetime] = lambda: datetime.now(UTC),
    sleep: Callable[[float], None] = time.sleep,
) -> None:
    """Sleeps into the next IST day when less than DAY_END_MARGIN of this one is left (once a
    night, at most three minutes; a run crossing midnight then never sees the day close)."""
    local = now().astimezone(IST)
    midnight = datetime.combine(local.date() + timedelta(days=1), datetime.min.time(), IST)
    left = midnight - local
    if left <= DAY_END_MARGIN:
        sleep(left.total_seconds() + 1)


def seed_open_rules(conn: Connection) -> None:
    """Outings allowed all day on every day type, as the campus default: tests that don't test
    the rules then pass at any time of day (clean_db waits out the closing minutes, see
    DAY_END_MARGIN). Rule tests narrow these with tests.helpers.set_rules.
    (The upsert also restores campus_settings, which the per-test TRUNCATE empties.)"""
    conn.execute(text("DELETE FROM hostels"))
    conn.execute(text("UPDATE campus_settings SET default_rule_set_id = NULL"))
    conn.execute(text("DELETE FROM rule_sets"))
    rule_set = conn.execute(
        text("INSERT INTO rule_sets (name) VALUES (:n) RETURNING id"), {"n": OPEN_RULES}
    ).scalar_one()
    conn.execute(
        text(
            "INSERT INTO day_rules (rule_set_id, day_type, opens_at, return_by) "
            "SELECT :s, d, '00:00', '23:59' "
            "FROM unnest(ARRAY['weekday', 'saturday', 'sunday', 'holiday']) AS d"
        ),
        {"s": rule_set},
    )
    conn.execute(
        text(
            "INSERT INTO campus_settings (id, default_rule_set_id) VALUES (1, :s) "
            "ON CONFLICT (id) DO UPDATE SET default_rule_set_id = EXCLUDED.default_rule_set_id"
        ),
        {"s": rule_set},
    )


@pytest.fixture
def clean_db(migrated_engine: Engine) -> Engine:
    """Starts every test with the open default rules; empties every table after the test."""
    wait_out_day_end()
    with migrated_engine.begin() as conn:
        seed_open_rules(conn)
    yield migrated_engine
    tables = ", ".join(t.name for t in Base.metadata.sorted_tables)
    with migrated_engine.begin() as conn:
        conn.execute(text(f"TRUNCATE {tables} RESTART IDENTITY CASCADE"))


@pytest.fixture
def db(clean_db: Engine) -> Connection:
    with clean_db.connect() as conn:
        yield conn
        conn.rollback()


@pytest.fixture
def settings(test_db_url: str) -> Settings:
    return Settings(
        _env_file=None,  # type: ignore[call-arg]
        database_url=test_db_url,
        jwt_secret=FAKE_SECRET,
        code_pepper=FAKE_SECRET[::-1],
        cors_origins="http://localhost:3000",
        app_env="development",
        allowed_email_domains="example.com,geu.ac.in",
        allowed_test_emails="tester@gmail.com",
        breach_check="off",  # no network: tests list their "breached" passwords (see breaches)
    )


class FakeClock:
    """Controllable time for the rate limiter."""

    def __init__(self) -> None:
        self.now = datetime.now(UTC)

    def __call__(self) -> datetime:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += timedelta(seconds=seconds)


@pytest.fixture
def clock(client: TestClient) -> FakeClock:
    """Swap in a rate limiter driven by a fake clock (same database and pool, same pepper)."""
    fake = FakeClock()
    client.app.state.limiter = RateLimiter(
        client.app.state.limiter_sessionmaker, FAKE_SECRET[::-1], clock=fake
    )
    return fake


@pytest.fixture
def client(settings: Settings, clean_db: Engine) -> TestClient:
    # psycopg async needs a selector loop (Windows default is Proactor).
    app = create_app(settings, start_jobs=False)
    app.state.mailer = MemoryMailer()  # tests read verification codes from here
    with TestClient(app, backend_options={"loop_factory": asyncio.SelectorEventLoop}) as c:
        yield c


@pytest.fixture
def breaches(client: TestClient) -> MemoryBreachChecker:
    """Add passwords to `.breached` to make the breached-password check reject them."""
    checker = MemoryBreachChecker()
    client.app.state.breaches = checker
    return checker
