"""What every HTTP response gets, as plain ASGI middleware (BaseHTTPMiddleware would buffer
bodies and get in the WebSocket's way).

- `ResponseHeaders` (outermost): a request id for every request, returned as X-Request-ID and
  put on every log line written while the request runs (`RequestIdFilter`). Only the web
  server may pass its own id along, with the shared INTERNAL_API_SECRET (as for
  X-Client-IP, api/deps.py); anyone else's is replaced. Also `X-Content-Type-Options:
  nosniff` on everything, and `Cache-Control: no-store` unless the route set its own:
  tokens and personal records must never sit in a browser's or a proxy's cache (OAuth 2.0,
  RFC 6749 section 5.1). GET /health is left cacheable.
- `BodyLimit`: a request body is refused past a cap before it is read, by its Content-Length
  and again while streaming (a chunked body has none). FastAPI reads and parses JSON before
  any dependency runs, so without this a sign-in could be sent megabytes that the rate
  limit never sees. The student import gets a bigger cap: its CSV may be 512 KB, and JSON
  escaping can double that. POST /errors keeps its own smaller one (api/errors.py).
"""

import hmac
import re
import uuid
from contextvars import ContextVar
from logging import Filter, LogRecord

from starlette.datastructures import MutableHeaders
from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api.deps import INTERNAL_AUTH_HEADER
from app.services.student_import import MAX_BYTES as IMPORT_MAX_BYTES

REQUEST_ID_HEADER = "X-Request-ID"
NO_REQUEST = "-"
_FORWARDED_ID = re.compile(r"^[A-Za-z0-9-]{8,64}$")

# Set at the start of each request. Each request runs in a task of its own (copied context),
# so the id never leaks into another request or into the sweep, which logs "-".
request_id: ContextVar[str] = ContextVar("request_id", default=NO_REQUEST)

MAX_BODY_BYTES = 64 * 1024
# Path -> cap. The import's CSV is capped at IMPORT_MAX_BYTES by the service once parsed.
LARGER_BODIES = {"/admin/students/import": 2 * IMPORT_MAX_BYTES + 64 * 1024}
TOO_LARGE = "Request too large"


class RequestIdFilter(Filter):
    """Gives every record a `request_id` for the log format ("-" outside a request)."""

    def filter(self, record: LogRecord) -> bool:
        record.request_id = request_id.get()
        return True


def _header(scope: Scope, name: bytes) -> str | None:
    for key, value in scope.get("headers", ()):
        if key == name:
            return value.decode("latin-1")
    return None


def _forwarded_id(scope: Scope) -> str | None:
    """The web server's own id for this request, only when it carries the shared secret."""
    app = scope.get("app")
    settings = getattr(getattr(app, "state", None), "settings", None)
    secret = getattr(settings, "internal_api_secret", None)
    sent = _header(scope, b"x-request-id")
    if secret is None or sent is None or not _FORWARDED_ID.match(sent):
        return None
    auth = _header(scope, INTERNAL_AUTH_HEADER.lower().encode()) or ""
    if not hmac.compare_digest(auth.encode(), secret.get_secret_value().encode()):
        return None
    return sent


class ResponseHeaders:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        rid = _forwarded_id(scope) or uuid.uuid4().hex
        request_id.set(rid)
        # Also on the request's state: the crash handler runs outside this middleware.
        scope.setdefault("state", {})["request_id"] = rid
        cacheable = scope["method"] in ("GET", "HEAD") and scope["path"] == "/health"

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers[REQUEST_ID_HEADER] = rid
                headers["X-Content-Type-Options"] = "nosniff"
                if not cacheable and "cache-control" not in headers:
                    headers["Cache-Control"] = "no-store"
            await send(message)

        await self.app(scope, receive, send_with_headers)


class BodyLimit:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        cap = LARGER_BODIES.get(scope["path"], MAX_BODY_BYTES)
        declared = _header(scope, b"content-length")
        if declared is not None:
            # isascii too: isdigit() alone accepts superscripts, which int() refuses. And a
            # length cap: int() refuses over 4300 digits (leading zeros count), and 19 digits
            # already exceed any body anyone sends.
            if len(declared) > 19 or not (declared.isascii() and declared.isdigit()):
                await JSONResponse({"detail": "Bad Content-Length"}, 400)(scope, receive, send)
                return
            if int(declared) > cap:
                await JSONResponse({"detail": TOO_LARGE}, 413)(scope, receive, send)
                return
        size = 0

        async def counted() -> Message:
            nonlocal size
            message = await receive()
            if message["type"] == "http.request":
                size += len(message.get("body", b""))
                if size > cap:
                    # Raised inside the route's body read, so the app answers it as any
                    # HTTPException (FastAPI passes these through).
                    raise HTTPException(413, detail=TOO_LARGE)
            return message

        await self.app(scope, counted, send)
