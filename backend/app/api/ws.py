"""Live location over WebSocket (PLAN §4.6).

Protocol (JSON messages):
  client -> {"type": "auth", "token": "<access JWT>"} | {"type": "auth", "guest_token": "..."}
            must be the first message, within AUTH_TIMEOUT seconds        (else close 4401)
  server -> {"type": "ready"}
  client -> {"type": "subscribe", "session_id": "..."} / {"type": "unsubscribe", ...}
  server -> {"type": "subscribed", "session_id", "location", "mocked_location"}
            | {"type": "pending", "session_id"}
            {"type": "granted", ...} | {"type": "location", ...} | {"type": "ended", "reason"}

Authorization is re-checked against the database for EVERY event before anything is sent,
so a revoked, expired, or stopped viewer never receives another location; nor does a device
signed out, or an account turned off, since connecting ("reauth_required", then 4401). Close codes:
4400 protocol error, 4401 not authenticated / token expired, 4403 access ended, 4404 unknown.

A viewer who can't be written to within DELIVER_TIMEOUT (a stalled connection) is dropped and
closed with 1013 (try again later), so whoever published the event (the sharer's location
update, the sweep) never waits longer than that for one slow viewer. They can connect again.

Limits. This path is outside the request body limit and the rate limiter, so it carries its own:
the server refuses an incoming message over its --ws-max-size before reading it (render.yaml;
MAX_MESSAGE_BYTES is the check on what did arrive), a guest token must belong to a viewer
before the socket is kept, sockets still waiting for their first message are capped per address,
signed-in sockets are capped in total, per credential and per sharer's guests (1013 past any),
and a connection sending more than MAX_MESSAGES in MESSAGE_WINDOW is closed (4400). A silent
socket is closed when its token expires (4401, after "reauth_required") and a socket with no
subscription after SUBSCRIBE_GRACE (4400), so no socket holds a place for nothing.
"""

import asyncio
import json
import logging
import time
import uuid
from collections import Counter, deque
from datetime import UTC, datetime

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from sqlalchemy import select
from starlette.websockets import WebSocketState

from app.api.deps import client_ip
from app.models import AccessChannel, SessionStatus, ShareSession, ShareViewer, User
from app.realtime import Event, Hub, LocationUpdated
from app.security.codes import hash_guest_token
from app.security.tokens import InvalidToken, decode_access_token
from app.services import locations as loc_svc
from app.services import refresh_tokens
from app.services.authz import Access, Principal, Role, is_live, resolve_access

router = APIRouter()
logger = logging.getLogger(__name__)

AUTH_TIMEOUT = 5.0
MAX_SUBSCRIPTIONS = 10
MAX_MESSAGE_BYTES = 4096
# One event's check and send to one viewer; past it the viewer is dropped (see _drop).
DELIVER_TIMEOUT = 5.0

CLOSE_PROTOCOL = 4400
CLOSE_UNAUTHENTICATED = 4401
CLOSE_ACCESS_ENDED = 4403
CLOSE_NOT_FOUND = 4404
CLOSE_TRY_AGAIN = 1013  # RFC 6455's "try again later": too slow or over a cap, not refused

# Open sockets, counted in this process (the service runs one instance, render.yaml). Starting
# points, not measured: every refusal is logged (at most once a minute), so a cap that real
# use reaches shows up there.
MAX_CONNECTIONS = 300  # signed-in sockets
# Sockets that haven't sent their first message yet, per address (deps.client_ip). The
# website's server opens every watch page's socket from its one address, but sends the auth
# message as soon as it connects, so its sockets stop counting here within milliseconds (the
# check of that message, a database read, is not counted).
MAX_UNAUTHENTICATED_PER_IP = 20
# Guest sockets on the shares of one account: guest links are cheap to make (one per code
# redeemed) and a pending guest's socket has no token to expire, so without this one account
# could hold most of MAX_CONNECTIONS. A share's real guests are a few people, a tab or two each.
MAX_GUEST_SOCKETS_PER_SHARER = 20
# A signed-in socket with no subscription is closed after this long (4400): a viewer's client
# subscribes as soon as it is ready, so an empty socket only holds a place.
SUBSCRIBE_GRACE = 30.0  # seconds
# One account or guest link. The website holds one socket per open watch page under the
# viewer's own credential, so this is also how many watch tabs one viewer can keep open.
MAX_CONNECTIONS_PER_PRINCIPAL = 5
# A real client sends its auth and a few subscribes. Counted per connection, in memory: the
# database limiter would add a write per message.
MAX_MESSAGES = 30
MESSAGE_WINDOW = 60.0  # seconds
REFUSAL_LOG_EVERY = 60.0  # seconds


def _uncount[K](counter: Counter[K], key: K) -> None:
    counter[key] -= 1
    if counter[key] <= 0:
        del counter[key]  # no empty entries left behind for keys that are gone


class Sockets:
    """The open sockets, for the caps. One per app (app.state.sockets).

    A socket that has not authenticated yet is counted only against its address (`arrive`), so
    anonymous sockets cannot hold the places signed-in viewers need; `total` and the other caps
    count signed-in sockets only (`claim`)."""

    def __init__(self) -> None:
        self.total = 0
        self.unauthenticated: Counter[str] = Counter()
        self._by_principal: Counter[uuid.UUID | bytes] = Counter()
        self._guests_by_sharer: Counter[uuid.UUID] = Counter()
        self._logged_at: dict[str, float] = {}

    def arrive(self, ip: str) -> bool:
        """Counts a socket waiting to authenticate; False past the cap for one address."""
        if self.unauthenticated[ip] >= MAX_UNAUTHENTICATED_PER_IP:
            self._refused("one address before sign-in", MAX_UNAUTHENTICATED_PER_IP)
            return False
        self.unauthenticated[ip] += 1
        return True

    def leave(self, ip: str) -> None:
        """The socket sent its first message or went: it no longer waits."""
        _uncount(self.unauthenticated, ip)

    def claim(self, key: uuid.UUID | bytes, sharer: uuid.UUID | None = None) -> bool:
        """Counts a signed-in socket; False past any cap (nothing was counted). `sharer`: the
        account whose share a guest socket belongs to."""
        if self.total >= MAX_CONNECTIONS:
            self._refused("all sockets", MAX_CONNECTIONS)
            return False
        if self._by_principal[key] >= MAX_CONNECTIONS_PER_PRINCIPAL:
            self._refused("one credential", MAX_CONNECTIONS_PER_PRINCIPAL)
            return False
        if sharer is not None and self._guests_by_sharer[sharer] >= MAX_GUEST_SOCKETS_PER_SHARER:
            self._refused("one sharer's guests", MAX_GUEST_SOCKETS_PER_SHARER)
            return False
        self.total += 1
        self._by_principal[key] += 1
        if sharer is not None:
            self._guests_by_sharer[sharer] += 1
        return True

    def release(self, key: uuid.UUID | bytes, sharer: uuid.UUID | None = None) -> None:
        """Uncounts a signed-in socket that `claim` counted, with the same arguments."""
        self.total -= 1
        _uncount(self._by_principal, key)
        if sharer is not None:
            _uncount(self._guests_by_sharer, sharer)

    def _refused(self, what: str, cap: int) -> None:
        # Never per refusal: a flood would otherwise write a log line for every attempt.
        now = time.monotonic()
        if now - self._logged_at.get(what, float("-inf")) >= REFUSAL_LOG_EVERY:
            self._logged_at[what] = now
            logger.warning("refused a live socket: the cap for %s (%d) is reached", what, cap)


def _ended_reason(access: Access) -> str:
    share = access.share
    if share is not None and share.status != SessionStatus.ACTIVE:
        return share.ended_reason or share.status.value
    if share is not None and not is_live(share, datetime.now(UTC)):
        return "expired"
    if access.viewer is not None:
        return access.viewer.status.value  # e.g. "revoked"
    return "ended"


class Connection:
    def __init__(
        self,
        websocket: WebSocket,
        principal: Principal,
        token_expires_at: datetime | None,
        sign_in: uuid.UUID | None = None,
        sharer: uuid.UUID | None = None,
    ) -> None:
        self.ws = websocket
        self.app = websocket.app
        self.hub: Hub = websocket.app.state.hub
        self.principal = principal
        self.token_expires_at = token_expires_at
        self.sign_in = sign_in  # the device's sign-in (refresh-token family), if named
        self.sharer = sharer  # a guest's: whose share its link belongs to
        self.subscriptions: dict[uuid.UUID, object] = {}
        self.pending: set[uuid.UUID] = set()
        self._send_lock = asyncio.Lock()
        self.closed = False
        self._closing: set[asyncio.Task[None]] = set()  # held so a close in progress isn't lost
        self._recent: deque[float] = deque()  # when this client's latest messages arrived
        self.empty_since = time.monotonic()  # since when it has had no subscription

    def wait_limit(self) -> float | None:
        """How long the socket may stay silent: until its token expires or, with nothing
        subscribed, until SUBSCRIBE_GRACE runs out. None: no limit."""
        limits = []
        if self.token_expires_at is not None:
            limits.append((self.token_expires_at - datetime.now(UTC)).total_seconds())
        if not self.subscriptions:
            limits.append(self.empty_since + SUBSCRIBE_GRACE - time.monotonic())
        return max(0.0, min(limits)) if limits else None

    # ---------- plumbing ----------

    def too_chatty(self) -> bool:
        """Counts one message from the client; True once it has sent more than MAX_MESSAGES
        within MESSAGE_WINDOW."""
        now = time.monotonic()
        while self._recent and now - self._recent[0] > MESSAGE_WINDOW:
            self._recent.popleft()
        self._recent.append(now)
        return len(self._recent) > MAX_MESSAGES

    async def send(self, message: dict) -> None:
        async with self._send_lock:
            if not self.closed and self.ws.application_state == WebSocketState.CONNECTED:
                await self.ws.send_json(message)

    async def close(self, code: int, reason: str = "") -> None:
        if self.closed:
            return
        self.closed = True
        self.unsubscribe_all()
        async with self._send_lock:
            if self.ws.application_state == WebSocketState.CONNECTED:
                await self.ws.close(code=code, reason=reason)

    def _drop(self) -> None:
        """Cuts off a viewer an event couldn't be delivered to in time. Never waits for the
        stalled socket: nothing more is sent to it from now (`closed`), it gets no more
        events, and the close itself runs on its own, bounded by the same timeout."""
        if self.closed:
            return
        self.closed = True
        self.unsubscribe_all()
        logger.warning("dropped a live viewer: an event took over %.0f s", DELIVER_TIMEOUT)
        task = asyncio.create_task(self._close_stalled())
        self._closing.add(task)
        task.add_done_callback(self._closing.discard)

    async def _close_stalled(self) -> None:
        try:
            async with asyncio.timeout(DELIVER_TIMEOUT):
                if self.ws.application_state == WebSocketState.CONNECTED:
                    await self.ws.close(code=CLOSE_TRY_AGAIN, reason="too slow")
        except Exception as e:  # already gone, or still stalled: the server's ping ends it
            logger.info("closing a dropped viewer failed (%s)", type(e).__name__)

    def token_expired(self) -> bool:
        return self.token_expires_at is not None and datetime.now(UTC) >= self.token_expires_at

    async def _check(self, session_id: uuid.UUID) -> tuple[Access, dict] | None:
        """Fresh DB session per check: never trust cached authorization. None: the account was
        turned off or this device signed out since connecting (its token hasn't expired)."""
        async with self.app.state.sessionmaker() as db:
            if not await self._signed_in(db):
                return None
            access = await resolve_access(db, session_id, self.principal)
            positions: dict = {}  # session_id, location, mocked_location
            if access.role in (Role.SHARER, Role.VIEWER):
                positions = (await loc_svc.latest(db, session_id)).model_dump(mode="json")
            return access, positions

    async def _signed_in(self, db) -> bool:
        user_id = self.principal.user_id
        if user_id is None:  # a guest: their viewer row is what resolve_access checks
            return True
        user = await db.get(User, user_id)
        if user is None or not user.active:
            return False
        return self.sign_in is None or await refresh_tokens.is_live(db, user_id, self.sign_in)

    async def _signed_out(self) -> None:
        await self.send({"type": "reauth_required"})
        await self.close(CLOSE_UNAUTHENTICATED, "signed out")

    async def _log(self, session_id: uuid.UUID, access: Access) -> None:
        """The viewer's visit, for the sharer's "Who looked" (one row per visit, not one per
        subscribe: locations.log_access)."""
        if access.role is Role.VIEWER and access.viewer is not None:
            async with self.app.state.sessionmaker() as db:
                await loc_svc.log_access(db, session_id, access.viewer.id, AccessChannel.WS)

    # ---------- client requests ----------

    async def subscribe(self, session_id: uuid.UUID) -> None:
        if session_id in self.subscriptions:
            return
        if len(self.subscriptions) >= MAX_SUBSCRIPTIONS:
            await self.send({"type": "error", "detail": "too many subscriptions"})
            return
        checked = await self._check(session_id)
        if checked is None:
            await self._signed_out()
            return
        access, positions = checked
        match access.role:
            case Role.SHARER | Role.VIEWER:
                self._attach(session_id)
                await self._log(session_id, access)
                await self.send({"type": "subscribed", **positions})
            case Role.PENDING:
                self._attach(session_id)
                self.pending.add(session_id)
                await self.send({"type": "pending", "session_id": str(session_id)})
            case Role.FORMER_VIEWER:
                await self.send(
                    {
                        "type": "ended",
                        "session_id": str(session_id),
                        "reason": _ended_reason(access),
                    }
                )
                if not self.subscriptions:
                    await self.close(CLOSE_ACCESS_ENDED, "access ended")
            case _:
                await self.send({"type": "error", "detail": "session not found"})
                if not self.subscriptions:
                    await self.close(CLOSE_NOT_FOUND, "session not found")

    def _attach(self, session_id: uuid.UUID) -> None:
        async def on_event(event: Event) -> None:
            # Bounded here, where the connection is known: the hub waits for every
            # subscriber, so one stalled viewer would otherwise hold whoever published.
            try:
                async with asyncio.timeout(DELIVER_TIMEOUT):
                    await self.deliver(session_id, event)
            except TimeoutError:
                self._drop()

        self.subscriptions[session_id] = on_event
        self.hub.subscribe(session_id, on_event)

    def unsubscribe(self, session_id: uuid.UUID) -> None:
        handler = self.subscriptions.pop(session_id, None)
        self.pending.discard(session_id)
        if handler is not None:
            self.hub.unsubscribe(session_id, handler)  # type: ignore[arg-type]
            if not self.subscriptions:  # its last one: SUBSCRIBE_GRACE starts again, only here
                self.empty_since = time.monotonic()

    def unsubscribe_all(self) -> None:
        for session_id in list(self.subscriptions):
            self.unsubscribe(session_id)

    # ---------- server events ----------

    async def deliver(self, session_id: uuid.UUID, event: Event) -> None:
        """Called for every hub event. Re-authorizes before sending anything."""
        if self.closed:
            return
        if self.token_expired():
            await self.send({"type": "reauth_required"})
            await self.close(CLOSE_UNAUTHENTICATED, "token expired")
            return

        checked = await self._check(session_id)
        if checked is None:
            await self._signed_out()
            return
        access, positions = checked
        if access.role in (Role.SHARER, Role.VIEWER):
            if session_id in self.pending:  # just approved
                self.pending.discard(session_id)
                await self._log(session_id, access)
                await self.send({"type": "granted", **positions})
            elif isinstance(event, LocationUpdated):
                await self.send({"type": "location", **positions})
            return
        if access.role is Role.PENDING:
            return  # still waiting; nothing to send

        # Access is gone (stopped, expired, revoked, contact removed, or no longer exists).
        self.unsubscribe(session_id)
        await self.send(
            {"type": "ended", "session_id": str(session_id), "reason": _ended_reason(access)}
        )
        if not self.subscriptions:
            await self.close(CLOSE_ACCESS_ENDED, "access ended")


async def _authenticate(websocket: WebSocket, message: dict) -> Connection | None:
    if message.get("type") != "auth":
        return None
    settings = websocket.app.state.settings
    if isinstance(token := message.get("token"), str):
        try:
            claims = decode_access_token(token, settings.jwt_secret.get_secret_value())
        except InvalidToken:
            return None
        async with websocket.app.state.sessionmaker() as db:
            # None also when that device was signed out
            user = await refresh_tokens.signed_in_user(db, claims.user_id, claims.session_id)
            if user is None or not user.active:
                return None
        return Connection(
            websocket, Principal(user_id=claims.user_id), claims.expires_at, claims.session_id
        )
    if isinstance(guest := message.get("guest_token"), str) and 0 < len(guest) <= 200:
        token_hash = hash_guest_token(guest)
        # Any string used to be kept as a "guest" until its first subscribe. Only that a viewer
        # holds this token is checked, whatever their status: a pending guest connects and
        # waits, and a revoked one still gets "ended" with its reason from subscribe.
        # Idle and per-sharer caps bound what such a socket can hold.
        async with websocket.app.state.sessionmaker() as db:
            sharer = await db.scalar(
                select(ShareSession.sharer_id)
                .join(ShareViewer, ShareViewer.session_id == ShareSession.id)
                .where(ShareViewer.guest_token_hash == token_hash)
                .limit(1)
            )
        if sharer is None:
            return None
        return Connection(websocket, Principal(guest_token_hash=token_hash), None, sharer=sharer)
    return None


async def _receive(websocket: WebSocket) -> dict:
    raw = await websocket.receive_text()
    if len(raw) > MAX_MESSAGE_BYTES:
        raise ValueError("message too large")
    message = json.loads(raw)
    if not isinstance(message, dict):
        raise ValueError("message must be a JSON object")
    return message


@router.websocket("/ws")
async def live(websocket: WebSocket) -> None:
    # CORS does not apply to WebSockets: check Origin ourselves. Native apps send none.
    origin = websocket.headers.get("origin")
    if origin is not None and origin.rstrip("/") not in websocket.app.state.settings.cors_origins:
        await websocket.close(code=1008)  # before accept -> handshake rejected
        return
    sockets: Sockets = websocket.app.state.sockets
    ip = client_ip(websocket)
    if not sockets.arrive(ip):
        await websocket.close(code=CLOSE_TRY_AGAIN)  # before accept, as above
        return
    waiting = True
    try:
        await websocket.accept()
        first = await _first_message(websocket)
        sockets.leave(ip)  # before its check: only a silent socket counts against the address
        waiting = False
        if first is None:
            return
        conn = await _authenticate(websocket, first)
        if conn is None:
            await websocket.close(code=CLOSE_UNAUTHENTICATED, reason="invalid credentials")
            return
        await _serve(conn, sockets)
    finally:
        if waiting:
            sockets.leave(ip)


async def _first_message(websocket: WebSocket) -> dict | None:
    """The first message, which must authenticate. None: the socket was closed or is gone."""
    try:
        return await asyncio.wait_for(_receive(websocket), AUTH_TIMEOUT)
    except WebSocketDisconnect:
        # Gone already, or closed by the server for a message over its size limit (1009).
        # Nothing is left to close: a second close there raises and logs a traceback per try.
        return None
    except (TimeoutError, ValueError):
        if websocket.application_state == WebSocketState.CONNECTED:
            await websocket.close(code=CLOSE_UNAUTHENTICATED, reason="authenticate first")
        return None


async def _serve(conn: Connection, sockets: Sockets) -> None:
    websocket = conn.ws
    key = conn.principal.user_id or conn.principal.guest_token_hash
    assert key is not None  # a principal is exactly one of the two
    if not sockets.claim(key, conn.sharer):
        await websocket.close(code=CLOSE_TRY_AGAIN, reason="too many connections")
        return

    try:
        await conn.send({"type": "ready"})
        while not conn.closed:
            try:
                message = await asyncio.wait_for(_receive(websocket), conn.wait_limit())
            except TimeoutError:
                # Silent past its limit: the token ran out, or nothing was subscribed in time.
                if conn.token_expired():
                    await conn.send({"type": "reauth_required"})
                    await conn.close(CLOSE_UNAUTHENTICATED, "token expired")
                elif not conn.subscriptions:
                    await conn.close(CLOSE_PROTOCOL, "no subscription")
                continue
            except ValueError:
                await conn.close(CLOSE_PROTOCOL, "malformed message")
                break
            try:
                kind = message.get("type")
                session_id = uuid.UUID(str(message.get("session_id")))
            except (ValueError, TypeError):
                await conn.close(CLOSE_PROTOCOL, "malformed message")
                break
            if conn.too_chatty():
                await conn.close(CLOSE_PROTOCOL, "too many messages")
                break
            if conn.token_expired():
                await conn.close(CLOSE_UNAUTHENTICATED, "token expired")
                break
            if kind == "subscribe":
                await conn.subscribe(session_id)
            elif kind == "unsubscribe":
                conn.unsubscribe(session_id)
                await conn.send({"type": "unsubscribed", "session_id": str(session_id)})
            else:
                await conn.close(CLOSE_PROTOCOL, "unknown message type")
    except WebSocketDisconnect:
        pass
    finally:
        conn.unsubscribe_all()
        conn.closed = True
        sockets.release(key, conn.sharer)
