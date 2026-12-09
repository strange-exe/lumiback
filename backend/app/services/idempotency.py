"""Idempotency-Key for the posts that notify every student (a board post, an office notice).

A phone that lost the answer to a post (a slow network, the app sent to the background) shows
"try again", and the retry used to post and push to every student a second time. Now the client
sends one key per form submission and reuses it on a retry: the first answer is stored with the
post, in the same transaction, and a repeat from the same sender to the same route gets that
answer back with nothing written, pushed or audited. Without a key nothing changes.

Two copies racing both write their post; the second commit fails on the unique key and rolls
back (its post and outbox rows with it), and is answered with the first one's stored answer.
Rows hold ids and counts only, and are deleted a day later (jobs/expiry.py).
"""

import uuid
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import IdempotentRequest

KEEP = timedelta(hours=24)


async def replay(
    session: AsyncSession, user_id: uuid.UUID, route: str, key: uuid.UUID | None
) -> dict | None:
    """The stored answer to this sender's earlier request with this key, if there was one."""
    if key is None:
        return None
    return await session.scalar(
        select(IdempotentRequest.response).where(
            IdempotentRequest.user_id == user_id,
            IdempotentRequest.route == route,
            IdempotentRequest.key == key,
        )
    )


def remember(
    session: AsyncSession, user_id: uuid.UUID, route: str, key: uuid.UUID | None, response: dict
) -> None:
    """Stores the answer with the request's own writes (the caller commits)."""
    if key is not None:
        session.add(IdempotentRequest(user_id=user_id, route=route, key=key, response=response))


async def commit(
    session: AsyncSession, user_id: uuid.UUID, route: str, key: uuid.UUID | None
) -> dict | None:
    """Commits; None when this request's writes stand. A copy of the same request that
    committed first wins: this one is rolled back and its stored answer returned."""
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        first = await replay(session, user_id, route, key)
        if first is None:
            raise
        return first
    return None
