"""Idempotency-Key for the posts that notify every student (a board post, an office notice)
and for a home-leave booking (which notifies the hostel office).

A phone that lost the answer to a post (a slow network, the app sent to the background) shows
"try again", and the retry used to post and push to every student a second time. Now the client
sends one key per form submission and reuses it on a retry: the first answer is stored with the
post, in the same transaction, and a repeat from the same sender to the same route gets that
answer back with nothing written, pushed or audited. Without a key nothing changes.

A key reused with other content (the warden turned on Recall or rewrote the text before trying
again) is refused (KeyReused, a 422), as Stripe does: replaying the first answer would say
"sent" for a message that never went out. The check is a SHA-256 of the request body, so the
text itself is never kept.

Two copies racing both write their post; the second commit fails on the unique key and rolls
back (its post and outbox rows with it), and is answered with the first one's stored answer.
Rows hold ids, counts and that hash only, and are deleted a day later (jobs/expiry.py).
"""

import hashlib
import json
import uuid
from datetime import timedelta

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import IdempotentRequest

KEEP = timedelta(hours=24)


class KeyReused(Exception):
    """This Idempotency-Key already answered a request with other content (main.py: a 422)."""

    detail = "This Idempotency-Key was already used for a different request. Send it as new."


def fingerprint(body: BaseModel) -> str:
    """SHA-256 (hex) of the request body in a canonical form: same content, same hash."""
    canonical = json.dumps(body.model_dump(mode="json"), sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode()).hexdigest()


async def replay(
    session: AsyncSession, user_id: uuid.UUID, route: str, key: uuid.UUID | None, digest: str
) -> dict | None:
    """The stored answer to this sender's earlier request with this key, if there was one.
    Raises KeyReused when that request had other content."""
    if key is None:
        return None
    row = (
        await session.execute(
            select(IdempotentRequest.response, IdempotentRequest.request_hash).where(
                IdempotentRequest.user_id == user_id,
                IdempotentRequest.route == route,
                IdempotentRequest.key == key,
            )
        )
    ).first()
    if row is None:
        return None
    if row.request_hash != digest:
        raise KeyReused
    return row.response


def remember(
    session: AsyncSession,
    user_id: uuid.UUID,
    route: str,
    key: uuid.UUID | None,
    digest: str,
    response: dict,
) -> None:
    """Stores the answer with the request's own writes (the caller commits)."""
    if key is not None:
        session.add(
            IdempotentRequest(
                user_id=user_id, route=route, key=key, request_hash=digest, response=response
            )
        )


async def commit(
    session: AsyncSession, user_id: uuid.UUID, route: str, key: uuid.UUID | None, digest: str
) -> dict | None:
    """Commits; None when this request's writes stand. A copy of the same request that
    committed first wins: this one is rolled back and its stored answer returned (or
    KeyReused, when the copy that won had other content)."""
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        first = await replay(session, user_id, route, key, digest)
        if first is None:
            raise
        return first
    return None
