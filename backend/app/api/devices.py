"""Push tokens for the mobile app: registered after sign-in, removed on sign-out."""

from datetime import UTC, datetime

from fastapi import APIRouter, Request, Response, status
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert

from app.api.deps import CurrentUser, LimiterDep, SessionDep, enforce
from app.models import PushToken
from app.schemas import PushTokenIn
from app.security.rate_limit import Limit

router = APIRouter(prefix="/devices", tags=["devices"])

# The app registers on start, after sign-in, when the token changes and each time a
# notification switch is flipped. Kept high on purpose: a phone refused here would miss its
# pushes until it registers again, which is worse than what the limit guards against.
PUSH_TOKENS_PER_USER = Limit(max_hits=60, window_seconds=3600)
# Far above one person's phones: the newest by last registration are kept.
MAX_TOKENS_PER_USER = 10


@router.post("/push-token", status_code=status.HTTP_204_NO_CONTENT)
async def register(
    body: PushTokenIn,
    me: CurrentUser,
    request: Request,
    session: SessionDep,
    limiter: LimiterDep,
) -> Response:
    """Idempotent. A token moves to whoever signed in on that phone most recently, so a shared
    or handed-down phone never pushes one student's notifications to another. It belongs to
    this sign-in: signing the device out (or a password reset) drops it. An account keeps its
    MAX_TOKENS_PER_USER most recently registered tokens."""
    await enforce(limiter, "push-token:user", str(me.id), PUSH_TOKENS_PER_USER)
    family = getattr(request.state, "session_id", None)
    now = datetime.now(UTC)
    values = {
        "user_id": me.id,
        "platform": body.platform,
        "muted": sorted(set(body.muted)),
        "family_id": family,
        # Updated every time: a phone back on older JS (an update rolled back) loses it.
        "draws_updates": body.draws_updates,
        "board": body.board,  # the same: older JS has no "Hostel board" channel
        "safety": body.safety,  # nor a "Safety alerts" channel
        "draws_checks": body.draws_checks,  # nor the task that draws the late check
        # On a new row too, from the same clock as an update: this registration is then the
        # account's newest and is never the one the cap below removes.
        "last_seen_at": now,
    }
    # One statement: the app registers on start and again right after sign-in, so two requests
    # for the same new token can overlap. A read-then-insert would let both insert, and the
    # second would fail on the unique token.
    await session.execute(
        insert(PushToken)
        .values(token=body.token, **values)
        .on_conflict_do_update(index_elements=["token"], set_=values)
    )
    # Without a cap an account could add rows without end (they go only after 90 days unseen).
    newest = (
        select(PushToken.id)
        .where(PushToken.user_id == me.id)
        .order_by(PushToken.last_seen_at.desc(), PushToken.id)
        .limit(MAX_TOKENS_PER_USER)
    )
    await session.execute(
        delete(PushToken).where(PushToken.user_id == me.id, PushToken.id.not_in(newest))
    )
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/push-token/remove", status_code=status.HTTP_204_NO_CONTENT)
async def remove(body: PushTokenIn, me: CurrentUser, session: SessionDep) -> Response:
    """Sign-out on this phone: stop pushing here. Only the signed-in owner can remove it."""
    await session.execute(
        delete(PushToken).where(PushToken.token == body.token, PushToken.user_id == me.id)
    )
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
