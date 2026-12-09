"""What every API response gets, the way hosted APIs do it (gap review 2026-12-07):

- a cap on request bodies before they are read (nginx, Django and API gateways cap them too);
- a request id on every response and log line, which a person can quote;
- `Cache-Control: no-store` and `nosniff`, so no token or record is kept in a cache;
- a crash answers JSON with its request id and lands on the developer's Errors page and in
  the daily digest, as do sweep failures and safety alerts that could not be delivered;
- database statement and idle-transaction timeouts, and a lock timeout for migrations.
"""

import asyncio
import io
import json
import logging
import re
import threading
import time

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import create_engine, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.pool import NullPool

from app import db as app_db
from app.api.deps import INTERNAL_AUTH_HEADER
from app.email import MemoryMailer
from app.main import configure_logging, create_app
from app.middleware import BodyLimit
from app.services import error_reports, outbox
from app.services.student_import import MAX_BYTES
from tests.conftest import alembic_config
from tests.helpers import PASSWORD, signup
from tests.test_errors import digests, groups, run_sweep
from tests.test_errors import post as post_report
from tests.test_view_as import make_developer

ID = re.compile(r"^[0-9a-f]{32}$")
INTERNAL = "internal-" + "Zq8Lm3Rt" * 5
LOGIN = {"email": "nobody@geu.ac.in", "password": PASSWORD}


@pytest.fixture
def lenient(settings, clean_db):
    """An app whose crashes come back as responses (the default client re-raises them)."""
    app = create_app(settings, start_jobs=False)
    app.state.mailer = MemoryMailer()
    with TestClient(
        app,
        raise_server_exceptions=False,
        backend_options={"loop_factory": asyncio.SelectorEventLoop},
    ) as c:
        yield c


@pytest.fixture
def dev(client, db):
    headers = signup(client, "dev@geu.ac.in", "Dev Eloper")[1]
    make_developer(db, "dev@geu.ac.in")
    return headers


# ---------- body size ----------


def test_an_oversized_declared_body_is_refused_before_sign_in_reads_it(client):
    padded = json.dumps({**LOGIN, "pad": "x" * (70 * 1024)})
    r = client.post("/auth/login", content=padded, headers={"Content-Type": "application/json"})
    assert r.status_code == 413, r.text
    assert r.json() == {"detail": "Request too large"}


def test_an_oversized_streamed_body_is_refused(client):
    def chunks():
        yield b'{"email": "nobody@geu.ac.in", "password": "'
        for _ in range(80):
            yield b"x" * 1024
        yield b'"}'

    r = client.post(
        "/auth/register", content=chunks(), headers={"Content-Type": "application/json"}
    )
    assert r.status_code == 413, r.text


def test_a_bad_content_length_is_a_400(client):
    r = client.post(
        "/auth/login",
        content=json.dumps(LOGIN),
        headers={"Content-Type": "application/json", "Content-Length": "12x"},
    )
    assert r.status_code == 400


def test_a_content_length_of_non_ascii_digits_is_a_400():
    """str.isdigit() accepts superscripts ("2" as byte 0xB2 in latin-1), which int() refuses:
    called straight on the middleware, as an HTTP client or server may refuse to send it."""
    sent: list[dict] = []

    async def app(scope, receive, send):
        raise AssertionError("the request must not reach the app")

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        sent.append(message)

    scope = {
        "type": "http",
        "method": "POST",
        "path": "/auth/login",
        "headers": [(b"content-length", bytes([0xB2]))],
    }
    asyncio.run(BodyLimit(app)(scope, receive, send))
    assert sent[0]["status"] == 400


def test_a_content_length_too_long_for_int_is_a_400():
    """int() refuses strings over 4300 digits (leading zeros count), and llhttp accepts them
    because they never overflow: a 400, not a crash."""
    sent: list[dict] = []

    async def app(scope, receive, send):
        raise AssertionError("the request must not reach the app")

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        sent.append(message)

    scope = {
        "type": "http",
        "method": "POST",
        "path": "/auth/login",
        "headers": [(b"content-length", b"0" * 5000 + b"1")],
    }
    asyncio.run(BodyLimit(app)(scope, receive, send))
    assert sent[0]["status"] == 400


def test_a_student_import_at_its_largest_still_gets_through(client):
    """The CSV may be 512 KB, and JSON escaping can double it (a quote becomes two bytes)."""
    csv = '"' * MAX_BYTES
    body = json.dumps({"csv": csv})
    assert len(body) > 2 * MAX_BYTES
    path = "/admin/students/import"
    r = client.post(path, content=body, headers={"Content-Type": "application/json"})
    assert r.status_code == 401  # read whole, then refused for want of a sign-in, not its size
    # The same body anywhere else is too large.
    assert client.post("/auth/login", content=body).status_code == 413


def test_ordinary_requests_are_unaffected(client):
    r = client.post("/auth/login", json=LOGIN)
    assert r.status_code == 401


# ---------- request id ----------


def test_every_response_carries_a_fresh_request_id(client):
    first = client.get("/health").headers.get("x-request-id", "")
    second = client.post("/auth/login", json=LOGIN).headers.get("x-request-id", "")
    assert ID.match(first) and ID.match(second) and first != second


def test_a_clients_own_request_id_is_ignored(client):
    r = client.get("/health", headers={"X-Request-ID": "made-up-by-a-client"})
    assert ID.match(r.headers["x-request-id"])


def test_the_web_servers_request_id_is_kept_when_it_brings_the_secret(client, settings):
    client.app.state.settings = settings.model_copy(
        update={"internal_api_secret": SecretStr(INTERNAL)}
    )
    good = {"X-Request-ID": "web-0123456789abcdef", INTERNAL_AUTH_HEADER: INTERNAL}
    assert client.get("/health", headers=good).headers["x-request-id"] == good["X-Request-ID"]
    wrong_secret = {**good, INTERNAL_AUTH_HEADER: "nope"}
    assert ID.match(client.get("/health", headers=wrong_secret).headers["x-request-id"])
    odd = {**good, "X-Request-ID": "has spaces and <tags>"}
    assert ID.match(client.get("/health", headers=odd).headers["x-request-id"])


def test_log_lines_name_the_request(client):
    async def probe() -> dict:
        logging.getLogger("app.probe").warning("probe line")
        return {}

    client.app.add_api_route("/test-only/probe", probe, methods=["GET"])
    configure_logging()
    [handler] = [h for h in logging.getLogger("app").handlers if getattr(h, "_lumiback", False)]
    buffer = io.StringIO()
    previous = handler.setStream(buffer)
    try:
        rid = client.get("/test-only/probe").headers["x-request-id"]
        logging.getLogger("app.jobs.expiry").info("outside any request")
    finally:
        handler.setStream(previous)
    lines = buffer.getvalue()
    assert f"WARNING app.probe [{rid}]: probe line" in lines
    assert "INFO app.jobs.expiry [-]: outside any request" in lines


def test_the_browser_may_read_the_request_id(client):
    r = client.get("/health", headers={"Origin": "http://localhost:3000"})
    assert "x-request-id" in r.headers["access-control-expose-headers"].lower()


# ---------- caching and sniffing ----------


def test_tokens_and_personal_data_are_never_cached(client):
    signup(client, "riya@geu.ac.in", "Riya Sharma")
    login = client.post("/auth/login", json={"email": "riya@geu.ac.in", "password": PASSWORD})
    tokens = login.json()
    refresh = client.post("/auth/refresh", json={"refresh_token": tokens["refresh_token"]})
    headers = {"Authorization": f"Bearer {refresh.json()['access_token']}"}
    me = client.get("/auth/me", headers=headers)
    profile = client.get("/profile", headers=headers)
    unauthorized = client.get("/auth/me")
    invalid = client.post("/auth/login", json={})
    for r in (login, refresh, me, profile, unauthorized, invalid):
        assert r.headers.get("cache-control") == "no-store", (r.request.url, r.status_code)
        assert r.headers.get("x-content-type-options") == "nosniff"


def test_a_routes_own_cache_header_is_kept_and_health_may_be_cached(client, db):
    from tests.helpers import make_admin

    headers = signup(client, "office@geu.ac.in", "Office")[1]
    make_admin(db, "office@geu.ac.in")
    r = client.get("/admin/reports", headers=headers)
    assert r.headers["cache-control"] == "private, no-store"
    health = client.get("/health")
    assert "cache-control" not in health.headers
    assert health.headers["x-content-type-options"] == "nosniff"


def test_cors_no_longer_allows_credentials(client):
    r = client.options(
        "/auth/me",
        headers={
            "Origin": "http://localhost:3000",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "authorization",
        },
    )
    assert r.status_code == 200
    assert "access-control-allow-credentials" not in r.headers


# ---------- server failures ----------


def test_a_crash_answers_json_and_lands_on_the_errors_page(lenient, clean_db, settings):
    async def boom(outing_id: int) -> dict:
        raise RuntimeError(f"riya@geu.ac.in broke outing {outing_id}")

    lenient.app.add_api_route("/test-only/boom/{outing_id}", boom, methods=["POST"])
    r = lenient.post("/test-only/boom/7", json={"password": "hunter2-secret"})
    assert r.status_code == 500
    rid = r.headers["x-request-id"]
    assert r.json() == {"detail": "Something went wrong", "request_id": rid}
    assert r.headers["cache-control"] == "no-store"
    assert r.headers["x-content-type-options"] == "nosniff"
    with clean_db.connect() as db:
        [group] = groups(db)
    assert group["platform"] == "server"
    assert group["message"] == "RuntimeError"
    assert group["route"] == "POST /test-only/boom/{outing_id}"
    assert group["app_version"] == lenient.app.version
    stored = json.dumps(group, default=str)
    assert "riya" not in stored and "hunter2" not in stored and "broke" not in stored


def test_a_crash_keeps_cors_headers_so_the_browser_can_read_the_request_id(lenient):
    """The catch-all handler runs outside CORSMiddleware: without these a cross-origin caller
    (the gate kiosk) could read neither the body nor X-Request-ID."""

    async def boom() -> dict:
        raise RuntimeError("boom")

    lenient.app.add_api_route("/test-only/boom", boom, methods=["GET"])
    r = lenient.get("/test-only/boom", headers={"Origin": "http://localhost:3000"})
    assert r.status_code == 500
    assert r.headers["access-control-allow-origin"] == "http://localhost:3000"
    assert "origin" in r.headers["vary"].lower()
    assert "x-request-id" in r.headers["access-control-expose-headers"].lower()
    other = lenient.get("/test-only/boom", headers={"Origin": "https://evil.example"})
    assert other.status_code == 500
    assert "access-control-allow-origin" not in other.headers


def test_a_crash_on_no_route_is_labelled_without_the_clients_method(lenient, clean_db):
    """Unmatched-route groups are exempt from the cap, so their label is fixed, never built
    from what the client sent."""

    async def broken(scope, receive, send):
        raise RuntimeError("boom")

    lenient.app.mount("/test-only/raw", broken)  # a raw ASGI mount sets no scope["route"]
    assert lenient.request("FROB", "/test-only/raw/x").status_code == 500
    with clean_db.connect() as db:
        [group] = groups(db)
    assert group["route"] == "unmatched route"


def test_the_same_crash_twice_is_one_group(lenient, clean_db):
    async def boom() -> dict:
        raise KeyError("x")

    lenient.app.add_api_route("/test-only/boom", boom, methods=["GET"])
    assert lenient.get("/test-only/boom").status_code == 500
    assert lenient.get("/test-only/boom").status_code == 500
    with clean_db.connect() as db:
        [group] = groups(db)
    assert group["count"] == 2


def test_a_crash_inside_a_library_points_at_our_own_code(lenient, clean_db):
    """The top frame and the stack keep app/ frames only: never the venv's (backend/.venv),
    a test's, or a pseudo-file such as <string>, so the group names where our code broke."""

    async def boom() -> dict:
        app_db.make_engine("bogus://x", pool_size=1, max_overflow=0)  # SQLAlchemy raises inside
        return {}

    lenient.app.add_api_route("/test-only/boom", boom, methods=["GET"])
    assert lenient.get("/test-only/boom").status_code == 500
    with clean_db.connect() as db:
        [group] = groups(db)
    assert group["top_frame"].startswith("at make_engine (app/db.py:"), group["top_frame"]
    stack = group["stack"]
    assert stack.startswith("at make_engine (app/db.py:"), stack
    for outside in (".venv", "site-packages", "tests/", "(<"):
        assert outside not in stack, stack


def test_the_same_crash_on_two_routes_is_two_groups(lenient, clean_db):
    async def boom() -> dict:
        raise KeyError("x")

    lenient.app.add_api_route("/test-only/one", boom, methods=["GET"])
    lenient.app.add_api_route("/test-only/two", boom, methods=["GET"])
    assert lenient.get("/test-only/one").status_code == 500
    assert lenient.get("/test-only/two").status_code == 500
    with clean_db.connect() as db:
        routes = sorted(g["route"] for g in groups(db))
    assert routes == ["GET /test-only/one", "GET /test-only/two"]


def test_a_report_cannot_relabel_a_server_group(lenient, clean_db):
    """Anyone can send a report; one with the server group's message and frame stays its own."""

    async def boom() -> dict:
        raise RuntimeError("x")

    lenient.app.add_api_route("/test-only/boom", boom, methods=["GET"])
    assert lenient.get("/test-only/boom").status_code == 500
    report = {"message": "RuntimeError", "stack": None, "route": "/made-up", "platform": "web"}
    assert post_report(lenient, **report).status_code == 204
    with clean_db.connect() as db:
        found = sorted((g["platform"], g["route"], g["count"]) for g in groups(db))
    assert found == [("server", "GET /test-only/boom", 1), ("web", "/made-up", 1)]


def test_a_server_crash_is_kept_when_reports_fill_the_cap(lenient, clean_db, monkeypatch):
    monkeypatch.setattr(error_reports, "MAX_GROUPS", 1)
    assert post_report(lenient, message="spray", stack=None).status_code == 204

    async def boom() -> dict:
        raise RuntimeError("x")

    lenient.app.add_api_route("/test-only/boom", boom, methods=["GET"])
    assert lenient.get("/test-only/boom").status_code == 500
    with clean_db.connect() as db:
        platforms = sorted(g["platform"] for g in groups(db))
    assert platforms == ["server", "web"]


def test_a_crash_still_reaches_the_test_client(client):
    """The handler answers, then the error still propagates (the server logs its traceback)."""

    async def boom() -> dict:
        raise RuntimeError("boom")

    client.app.add_api_route("/test-only/boom", boom, methods=["GET"])
    with pytest.raises(RuntimeError):
        client.get("/test-only/boom")


def test_a_sweep_failure_is_recorded(client, db, monkeypatch):
    async def broken(*args, **kwargs):
        raise ConnectionError("provider said no to owner@example.com")

    monkeypatch.setattr(outbox, "deliver", broken)
    run_sweep(client)
    [group] = groups(db)
    assert group["platform"] == "server"
    assert group["message"] == "ConnectionError"
    assert group["route"] == "sweep: alert delivery"
    assert "owner@" not in json.dumps(group, default=str)


def _outbox_row(db, key: str, kind: str, last_error: str) -> None:
    db.execute(
        text(
            "INSERT INTO alert_outbox (key, kind, mode, failed_at, last_error) "
            "VALUES (:k, :kind, 'email', now(), :e)"
        ),
        {"k": key, "kind": kind, "e": last_error},
    )
    db.commit()


def test_alerts_given_up_on_are_in_the_digest(client, db):
    _outbox_row(db, "late:1", "late_alert", "TimeoutError")
    _outbox_row(db, "late:2", "late_alert", "push failed")
    _outbox_row(db, "esc:1", "escalation", "ConnectError")
    _outbox_row(db, "late:3", "late_alert", "cancelled")
    _outbox_row(db, "late:4", "late_alert", "recipient no longer eligible")
    run_sweep(client, digest_to="owner@example.com")
    [mail] = digests(client)  # sent even with no error reports
    assert mail.subject == "Lumiback: 3 alerts or notices not delivered since the last digest"
    # Every kind counts (notices and the digest itself too), so the body doesn't call them all
    # safety alerts.
    assert "3 alerts or notices could not be delivered" in mail.body
    assert "safety" not in mail.body
    assert "- late_alert: 2" in mail.body
    assert "- escalation: 1" in mail.body


def test_a_digest_with_errors_and_undelivered_alerts_keeps_them_apart(client, db):
    """A subject of N errors "and" M alerts not delivered read as if the errors were too."""
    _outbox_row(db, "late:1", "late_alert", "TimeoutError")
    for message in ("Network request failed", "Timed out", "Bad answer"):
        post_report(client, message=message, stack=None)
    run_sweep(client, digest_to="owner@example.com")
    [mail] = digests(client)
    assert mail.subject == (
        "Lumiback: 3 errors; 1 alert or notice not delivered since the last digest"
    )


def test_the_status_panel_counts_undelivered_alerts(client, db, dev):
    _outbox_row(db, "late:1", "late_alert", "TimeoutError")
    _outbox_row(db, "late:2", "late_alert", "cancelled")
    r = client.get("/meta/status", headers=dev)
    assert r.json()["undelivered_alerts"] == 1


# ---------- database timeouts ----------


def _show(client, setting: str, long: bool = False) -> str:
    async def read() -> str:
        async with client.app.state.sessionmaker() as session:
            if long:
                await app_db.allow_long_queries(session)
            return await session.scalar(text(f"SHOW {setting}"))

    return client.portal.call(read)


def test_pooled_connections_have_statement_and_idle_timeouts(client):
    for _ in range(2):  # a connection back from the pool keeps them
        assert _show(client, "statement_timeout") == "15s"
        assert _show(client, "idle_in_transaction_session_timeout") == "1min"


def test_long_reports_get_more_time_only_in_their_transaction(client):
    assert _show(client, "statement_timeout", long=True) == "1min"
    assert _show(client, "statement_timeout") == "15s"


def test_a_migration_blocked_by_a_lock_fails_fast(migrated_engine, test_db_url):
    """Behind a long transaction, a migration gives up after lock_timeout instead of waiting,
    and making every query queued behind its lock wait too."""
    held = threading.Event()
    release = threading.Event()

    def hold() -> None:
        engine = create_engine(test_db_url, poolclass=NullPool)
        with engine.connect() as conn:
            conn.execute(text("LOCK TABLE alembic_version IN ACCESS EXCLUSIVE MODE"))
            held.set()
            release.wait(30)
            conn.rollback()
        engine.dispose()

    holder = threading.Thread(target=hold)
    holder.start()
    try:
        assert held.wait(10)
        timer = threading.Timer(20, release.set)
        timer.start()
        started = time.monotonic()
        with pytest.raises(OperationalError, match="lock timeout"):
            from alembic import command

            command.upgrade(alembic_config(test_db_url), "head")
        assert time.monotonic() - started < 15
    finally:
        release.set()
        holder.join()
