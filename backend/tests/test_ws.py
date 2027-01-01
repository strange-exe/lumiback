"""WebSocket: auth in first message, Origin check, per-message authorization (A3, A4, A11)."""

import asyncio
import time
import uuid
from contextlib import ExitStack, suppress
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import text
from starlette.websockets import WebSocketDisconnect

from app.api import ws as ws_module
from app.realtime import LocationUpdated
from app.security.tokens import ACCESS_TTL, create_access_token
from tests.conftest import FAKE_SECRET
from tests.helpers import befriend, login, share_with, signup


def fix(lat=30.3165, **extra):
    return {
        "lat": lat,
        "lng": 78.03,
        "accuracy_m": 10,
        "recorded_at": datetime.now(UTC).isoformat(),
        **extra,
    }


def bearer(headers: dict) -> str:
    return headers["Authorization"].removeprefix("Bearer ")


@pytest.fixture
def connect(client):
    """Open authenticated sockets; every socket is properly exited at teardown."""
    stack = ExitStack()

    def _connect(token: str | None = None, guest: str | None = None, **kw):
        ws = stack.enter_context(client.websocket_connect("/ws", **kw))
        ws.send_json(
            {"type": "auth", "token": token} if token else {"type": "auth", "guest_token": guest}
        )
        assert ws.receive_json() == {"type": "ready"}
        return ws

    yield _connect
    with suppress(Exception):
        stack.close()


def closed_with(ws) -> int:
    with pytest.raises(WebSocketDisconnect) as exc:
        while True:
            ws.receive_json()
    return exc.value.code


@pytest.fixture
def shared(client):
    _, riya = signup(client, "riya@example.com", "Riya")
    arjun_user, arjun = signup(client, "arjun@example.com", "Arjun")
    _, mallory = signup(client, "mallory@example.com", "Mallory")
    befriend(client, riya, "arjun@example.com", arjun)
    s = share_with(client, riya, [arjun_user["id"]])
    client.put(f"/sessions/{s['id']}/location", json=fix(), headers=riya)
    return {"riya": riya, "arjun": arjun, "mallory": mallory, "s": s, "id": s["id"]}


def subscribe(ws, session_id):
    ws.send_json({"type": "subscribe", "session_id": session_id})
    return ws.receive_json()


# ---------- handshake & auth ----------


def test_first_message_must_authenticate(client, shared):
    with client.websocket_connect("/ws") as ws:
        ws.send_json({"type": "subscribe", "session_id": shared["id"]})
        assert closed_with(ws) == 4401


def test_invalid_token_rejected(client):
    with client.websocket_connect("/ws") as ws:
        ws.send_json({"type": "auth", "token": "not-a-jwt"})
        assert closed_with(ws) == 4401


def test_silent_client_is_closed_after_timeout(client, monkeypatch):
    monkeypatch.setattr(ws_module, "AUTH_TIMEOUT", 0.2)
    with client.websocket_connect("/ws") as ws:
        assert closed_with(ws) == 4401


def test_foreign_origin_is_rejected_at_handshake(client):
    with pytest.raises(WebSocketDisconnect) as exc:
        with client.websocket_connect("/ws", headers={"origin": "https://evil.example"}):
            pass
    assert exc.value.code == 1008


def test_allowed_origin_and_native_apps_connect(connect, shared):
    token = bearer(shared["arjun"])
    for headers in ({"origin": "http://localhost:3000"}, {}):
        ws = connect(token, headers=headers)
        ws.close()


# ---------- streaming ----------


def test_viewer_gets_snapshot_then_live_updates_and_is_logged(connect, client, shared):
    """A11 (WS): a subscription is logged once."""
    ws = connect(bearer(shared["arjun"]))
    first = subscribe(ws, shared["id"])
    assert first["type"] == "subscribed"
    assert first["location"]["lat"] == pytest.approx(30.3165)

    client.put(f"/sessions/{shared['id']}/location", json=fix(lat=30.5), headers=shared["riya"])
    update = ws.receive_json()
    assert update["type"] == "location" and update["location"]["lat"] == 30.5
    assert update["session_id"] == shared["id"] and update["mocked_location"] is None

    # A mock-location fix arrives beside the real one, never in its place.
    client.put(
        f"/sessions/{shared['id']}/location",
        json=fix(lat=12.9, mocked=True),
        headers=shared["riya"],
    )
    update = ws.receive_json()
    assert update["location"]["lat"] == 30.5 and update["mocked_location"]["lat"] == 12.9

    log = client.get(f"/sessions/{shared['id']}/access-log", headers=shared["riya"]).json()
    assert [(e["viewer_name"], e["channel"]) for e in log] == [("Arjun", "ws")]
    ws.close()


def test_stranger_cannot_subscribe(connect, shared):
    ws = connect(bearer(shared["mallory"]))
    assert subscribe(ws, shared["id"])["type"] == "error"
    assert closed_with(ws) == 4404
    ws = connect(bearer(shared["mallory"]))
    assert subscribe(ws, str(uuid.uuid4()))["type"] == "error"


# ---------- A3: revocation and stop cut the stream ----------


def test_revoked_viewer_is_told_and_disconnected_within_2s(connect, client, shared):
    """A3 + the stop-to-access-loss metric."""
    ws = connect(bearer(shared["arjun"]))
    subscribe(ws, shared["id"])
    viewer_id = shared["s"]["viewers"][0]["id"]

    started = time.perf_counter()
    client.post(f"/sessions/{shared['id']}/viewers/{viewer_id}/revoke", headers=shared["riya"])
    ended = ws.receive_json()
    elapsed = time.perf_counter() - started

    assert ended == {"type": "ended", "session_id": shared["id"], "reason": "revoked"}
    assert closed_with(ws) == 4403
    assert elapsed < 2.0, f"access loss took {elapsed:.3f}s"
    assert (
        client.get(f"/sessions/{shared['id']}/location", headers=shared["arjun"]).status_code == 403
    )


def test_stop_ends_every_viewer_stream(connect, client, shared):
    ws = connect(bearer(shared["arjun"]))
    subscribe(ws, shared["id"])
    client.post(f"/sessions/{shared['id']}/stop", headers=shared["riya"])
    assert ws.receive_json()["reason"] == "stopped_by_sharer"
    assert closed_with(ws) == 4403


def test_authorization_is_rechecked_on_every_message_not_cached(connect, client, shared, db):
    """Revoke straight in the database (no hub event). The next update must not be delivered."""
    ws = connect(bearer(shared["arjun"]))
    subscribe(ws, shared["id"])
    db.execute(text("UPDATE share_viewers SET status = 'revoked', revoked_at = now()"))
    db.commit()

    client.put(f"/sessions/{shared['id']}/location", json=fix(lat=31.0), headers=shared["riya"])
    message = ws.receive_json()
    assert message["type"] == "ended"
    assert "location" not in message
    assert closed_with(ws) == 4403


def test_expired_session_closes_on_the_next_event(connect, client, shared, db):
    """A4 (WS): expiry needs no job; any event triggers the re-check."""
    ws = connect(bearer(shared["arjun"]))
    subscribe(ws, shared["id"])
    db.execute(
        text(
            "UPDATE share_sessions SET created_at = now() - interval '2 hours', "
            "ends_at = now() - interval '1 second'"
        )
    )
    db.commit()
    client.portal.call(client.app.state.hub.publish, LocationUpdated(uuid.UUID(shared["id"])))
    assert ws.receive_json() == {"type": "ended", "session_id": shared["id"], "reason": "expired"}
    assert closed_with(ws) == 4403


def test_expired_access_token_closes_the_connection(connect, client, shared):
    user_id = client.get("/auth/me", headers=shared["arjun"]).json()["id"]
    # 3 s of life: enough to connect and subscribe even on a busy machine (1 s made this flaky
    # when the suite ran alongside other jobs), then it lapses mid-connection.
    almost_expired = create_access_token(
        uuid.UUID(user_id), FAKE_SECRET, now=datetime.now(UTC) - ACCESS_TTL + timedelta(seconds=3)
    )
    ws = connect(almost_expired)
    subscribe(ws, shared["id"])
    time.sleep(3.2)
    client.put(f"/sessions/{shared['id']}/location", json=fix(), headers=shared["riya"])
    assert ws.receive_json() == {"type": "reauth_required"}
    assert closed_with(ws) == 4401


# ---------- pending guests ----------


def test_pending_guest_is_granted_live_when_sharer_approves(connect, client):
    _, riya = signup(client, "riya@example.com", "Riya")
    s = client.post("/sessions", json={"source": "tab_live"}, headers=riya).json()
    code = client.post(f"/sessions/{s['id']}/codes", headers=riya).json()["code"]
    joined = client.post("/codes/redeem", json={"code": code, "guest_label": "Mom"}).json()

    ws = connect(guest=joined["guest_token"])
    assert subscribe(ws, s["id"]) == {"type": "pending", "session_id": s["id"]}

    client.put(f"/sessions/{s['id']}/location", json=fix(), headers=riya)  # not delivered
    client.post(f"/sessions/{s['id']}/viewers/{joined['viewer_id']}/approve", headers=riya)
    granted = ws.receive_json()
    assert granted["type"] == "granted" and granted["location"] is not None

    client.put(f"/sessions/{s['id']}/location", json=fix(lat=30.9), headers=riya)
    assert ws.receive_json()["location"]["lat"] == 30.9
    ws.close()


# ---------- protocol hygiene ----------


def test_malformed_messages_close_the_connection(connect, shared):
    ws = connect(bearer(shared["arjun"]))
    ws.send_text("{not json")
    assert closed_with(ws) == 4400
    ws = connect(bearer(shared["arjun"]))
    ws.send_json({"type": "dance", "session_id": shared["id"]})
    assert closed_with(ws) == 4400


def test_an_oversize_message_closes_the_connection(connect, client, shared):
    """The application's own check; the server's frame limit (--ws-max-size) sits in front of
    it in production and cannot be reached through the test client."""
    ws = connect(bearer(shared["arjun"]))
    ws.send_json({"type": "subscribe", "session_id": shared["id"], "pad": "x" * 5000})
    assert closed_with(ws) == 4400
    with client.websocket_connect("/ws") as ws:
        ws.send_json({"type": "auth", "token": bearer(shared["arjun"]), "pad": "x" * 5000})
        assert closed_with(ws) == 4401


def test_a_message_flood_closes_the_connection(connect, shared, monkeypatch):
    monkeypatch.setattr(ws_module, "MAX_MESSAGES", 3)
    ws = connect(bearer(shared["arjun"]))
    for _ in range(3):
        ws.send_json({"type": "unsubscribe", "session_id": shared["id"]})
        assert ws.receive_json()["type"] == "unsubscribed"
    ws.send_json({"type": "unsubscribe", "session_id": shared["id"]})
    assert closed_with(ws) == 4400


def test_an_unknown_guest_token_is_rejected(client, shared):
    """A made-up guest token is not kept open as a "guest" waiting for its first subscribe."""
    with client.websocket_connect("/ws") as ws:
        ws.send_json({"type": "auth", "guest_token": "x" * 40})
        assert closed_with(ws) == 4401  # and never "ready"


def test_one_credential_gets_a_few_sockets_only(connect, client, shared, monkeypatch):
    monkeypatch.setattr(ws_module, "MAX_CONNECTIONS_PER_PRINCIPAL", 2)
    token = bearer(shared["arjun"])
    first, second = connect(token), connect(token)
    with client.websocket_connect("/ws") as third:
        third.send_json({"type": "auth", "token": token})
        assert closed_with(third) == 1013
    other = connect(bearer(shared["riya"]))  # someone else is not counted with them
    assert subscribe(second, shared["id"])["type"] == "subscribed"  # the kept ones still work

    first.close()
    for _ in range(50):  # the server notices the close on its own task
        if client.app.state.sockets.total == 2:
            break
        time.sleep(0.02)
    again = connect(token)
    assert subscribe(again, shared["id"])["type"] == "subscribed"
    other.close()


def eventually(check) -> None:
    for _ in range(50):  # the server notices a close on its own task
        if check():
            return
        time.sleep(0.02)
    assert check()


def wait_for_total(client, n: int) -> None:
    eventually(lambda: client.app.state.sockets.total == n)


def test_signed_in_sockets_are_capped_in_total(connect, client, shared, monkeypatch):
    monkeypatch.setattr(ws_module, "MAX_CONNECTIONS", 2)
    first = connect(bearer(shared["arjun"]))
    second = connect(bearer(shared["riya"]))
    with client.websocket_connect("/ws") as third:
        third.send_json({"type": "auth", "token": bearer(shared["mallory"])})
        assert closed_with(third) == 1013  # refused once it is known who it is
    second.close()
    wait_for_total(client, 1)  # a refused or closed socket frees its place
    connect(bearer(shared["mallory"]))
    first.close()


def test_sockets_that_have_not_signed_in_hold_no_place_in_the_total(
    connect, client, shared, monkeypatch
):
    """Waiting for an auth message costs nothing of the shared cap: anonymous sockets that
    never authenticate cannot lock signed-in watchers out."""
    monkeypatch.setattr(ws_module, "MAX_CONNECTIONS", 1)
    with client.websocket_connect("/ws"), client.websocket_connect("/ws"):  # silent
        assert client.app.state.sockets.total == 0
        ws = connect(bearer(shared["arjun"]))
        assert subscribe(ws, shared["id"])["type"] == "subscribed"
        ws.close()


def test_sockets_that_have_not_signed_in_are_capped_per_address(
    connect, client, shared, monkeypatch
):
    monkeypatch.setattr(ws_module, "MAX_UNAUTHENTICATED_PER_IP", 1)
    with client.websocket_connect("/ws"):  # one silent socket from this address
        with pytest.raises(WebSocketDisconnect) as exc:
            with client.websocket_connect("/ws"):
                pass
        assert exc.value.code == 1013  # refused at the handshake
    eventually(lambda: not client.app.state.sockets.unauthenticated)
    ws = connect(bearer(shared["arjun"]))  # the place is free again once it went
    ws.close()


def test_a_slow_sign_in_check_holds_no_place_for_its_address(connect, client, shared, monkeypatch):
    """The website's server opens every watch page's socket from one address and sends the
    auth message at once: a slow database check of it must not count as waiting."""
    monkeypatch.setattr(ws_module, "MAX_UNAUTHENTICATED_PER_IP", 1)
    real = ws_module._authenticate

    async def slow(websocket, message):
        await asyncio.sleep(3)  # longer than eventually() waits
        return await real(websocket, message)

    monkeypatch.setattr(ws_module, "_authenticate", slow)
    with client.websocket_connect("/ws") as first:
        first.send_json({"type": "auth", "token": bearer(shared["arjun"])})
        eventually(lambda: not client.app.state.sockets.unauthenticated)
        connect(bearer(shared["riya"]))  # admitted while the first is still being checked
        assert first.receive_json() == {"type": "ready"}


def test_a_socket_that_never_subscribes_is_closed(connect, shared, monkeypatch):
    monkeypatch.setattr(ws_module, "SUBSCRIBE_GRACE", 0.3)
    ws = connect(bearer(shared["arjun"]))
    assert closed_with(ws) == 4400


def test_a_socket_left_with_no_subscription_is_closed(connect, shared, monkeypatch):
    monkeypatch.setattr(ws_module, "SUBSCRIBE_GRACE", 0.3)
    ws = connect(bearer(shared["arjun"]))
    assert subscribe(ws, shared["id"])["type"] == "subscribed"
    time.sleep(0.5)  # subscribed: kept past the grace
    ws.send_json({"type": "unsubscribe", "session_id": shared["id"]})
    assert ws.receive_json()["type"] == "unsubscribed"
    assert closed_with(ws) == 4400


def test_a_silent_socket_is_closed_when_its_token_expires(connect, client, shared):
    """No message and no event: the token's expiry alone ends the stream."""
    user_id = client.get("/auth/me", headers=shared["arjun"]).json()["id"]
    almost_expired = create_access_token(
        uuid.UUID(user_id), FAKE_SECRET, now=datetime.now(UTC) - ACCESS_TTL + timedelta(seconds=3)
    )
    ws = connect(almost_expired)
    subscribe(ws, shared["id"])
    assert ws.receive_json() == {"type": "reauth_required"}
    assert closed_with(ws) == 4401


def test_guest_sockets_are_capped_per_sharer(connect, client, monkeypatch):
    """One account's guest links cannot hold more than a share's worth of sockets."""
    monkeypatch.setattr(ws_module, "MAX_GUEST_SOCKETS_PER_SHARER", 2)
    _, riya = signup(client, "riya@example.com", "Riya")
    s = client.post("/sessions", json={"source": "tab_live"}, headers=riya).json()
    guests = []
    for label in ("A", "B", "C"):
        code = client.post(f"/sessions/{s['id']}/codes", headers=riya).json()["code"]
        joined = client.post("/codes/redeem", json={"code": code, "guest_label": label}).json()
        guests.append(joined["guest_token"])
    first, _ = connect(guest=guests[0]), connect(guest=guests[1])
    with client.websocket_connect("/ws") as third:
        third.send_json({"type": "auth", "guest_token": guests[2]})
        assert closed_with(third) == 1013
    first.close()
    wait_for_total(client, 1)
    connect(guest=guests[2])


def test_closing_a_socket_unsubscribes_it(connect, client, shared):
    ws = connect(bearer(shared["arjun"]))
    subscribe(ws, shared["id"])
    hub = client.app.state.hub
    assert hub.subscriber_count(uuid.UUID(shared["id"])) == 1
    ws.close()
    time.sleep(0.2)
    assert hub.subscriber_count(uuid.UUID(shared["id"])) == 0


def test_a_stalled_viewer_is_dropped_and_does_not_hold_the_others(
    connect, client, shared, monkeypatch
):
    """A viewer whose connection stopped taking data must not hold whoever published (the
    sharer's location update, the sweep) or the other viewers."""
    stalled_id = uuid.UUID(client.get("/auth/me", headers=shared["arjun"]).json()["id"])
    stalled = connect(bearer(shared["arjun"]))
    healthy = connect(bearer(shared["riya"]))
    assert subscribe(stalled, shared["id"])["type"] == "subscribed"
    assert subscribe(healthy, shared["id"])["type"] == "subscribed"
    real_send = ws_module.Connection.send

    async def send(self, message: dict) -> None:
        if self.principal.user_id == stalled_id:
            await asyncio.sleep(30)  # a write that never finishes
        await real_send(self, message)

    monkeypatch.setattr(ws_module.Connection, "send", send)
    monkeypatch.setattr(ws_module, "DELIVER_TIMEOUT", 0.2)
    hub = client.app.state.hub
    started = time.monotonic()
    client.portal.call(hub.publish, LocationUpdated(uuid.UUID(shared["id"])))
    assert time.monotonic() - started < 2  # one timeout, not the stalled write

    assert healthy.receive_json()["type"] == "location"
    assert closed_with(stalled) == 1013  # told to try again, without being waited for
    assert hub.subscriber_count(uuid.UUID(shared["id"])) == 1  # it gets no more events
    # The sharer's next fix is answered at once and still reaches the healthy viewer.
    started = time.monotonic()
    r = client.put(f"/sessions/{shared['id']}/location", json=fix(lat=30.9), headers=shared["riya"])
    assert r.status_code == 204 and time.monotonic() - started < 2
    assert healthy.receive_json()["location"]["lat"] == 30.9


@pytest.mark.parametrize("how", ["signed_out", "turned_off"])
def test_a_stream_stops_when_its_sign_in_ends(connect, client, shared, db, how):
    """A device signed out (or an account turned off) mid-stream gets no further locations,
    even though its access token hasn't expired yet."""
    tokens = login(client, "arjun@example.com")
    ws = connect(tokens["access_token"])
    assert subscribe(ws, shared["id"])["type"] == "subscribed"
    if how == "signed_out":
        out = client.post("/auth/logout", json={"refresh_token": tokens["refresh_token"]})
        assert out.status_code == 204
    else:
        db.execute(
            text("UPDATE users SET deactivated_at = now() WHERE email = 'arjun@example.com'")
        )
        db.commit()
    client.put(f"/sessions/{shared['id']}/location", json=fix(lat=31.2), headers=shared["riya"])
    assert ws.receive_json() == {"type": "reauth_required"}
    assert closed_with(ws) == 4401


def test_a_fresh_login_token_works(connect, client, shared):
    tokens = login(client, "arjun@example.com")
    ws = connect(tokens["access_token"])
    assert subscribe(ws, shared["id"])["type"] == "subscribed"
    ws.close()
