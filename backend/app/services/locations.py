"""Latest-location storage and the access log.

At most two rows per session are kept (upsert): the latest real fix and the latest mock-location
fix. Both are deleted when the session ends.
"""

import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.models import (
    AccessChannel,
    AccessLog,
    Location,
    SessionStatus,
    ShareSession,
    ShareViewer,
    User,
)
from app.schemas import AccessLogEntry, LocationIn, LocationOut, SessionLocationOut

STALE_AFTER = timedelta(seconds=60)
MAX_CLOCK_SKEW = timedelta(minutes=2)
VISIT_GAP = timedelta(minutes=10)  # a viewer's reads closer together than this are one visit
TOUCH_EVERY = timedelta(minutes=1)  # how often a running visit's time is moved forward


class FutureTimestamp(Exception):
    """recorded_at is too far ahead of server time."""


class SessionNotLive(Exception):
    """The session ended (or expired) before this update could be stored."""


async def upsert(session: AsyncSession, share_id: uuid.UUID, body: LocationIn) -> bool:
    """Stores the fix. True when it is the share's first one (nothing had checked in before)."""
    now = datetime.now(UTC)
    if body.recorded_at > now + MAX_CLOCK_SKEW:
        raise FutureTimestamp
    # Recording the check-in UPDATEs the session row, which locks it against `stop` (an UPDATE of
    # the same row): either this location is written first and stop deletes it, or stop wins and
    # the WHERE no longer matches. Without the lock, a location could outlive a stopped session.
    # (An exclusive lock from the start: two writers upgrading FOR SHARE locks would deadlock.)
    # The last check-in is read under that same lock, so only one fix can be the first.
    seen_before = await session.scalar(
        select(ShareSession.sharer_seen_at).where(ShareSession.id == share_id).with_for_update()
    )
    live = (
        await session.execute(
            update(ShareSession)
            .where(
                ShareSession.id == share_id,
                ShareSession.status == SessionStatus.ACTIVE,
                ShareSession.ends_at > now,
            )
            .values(sharer_seen_at=now)
            .returning(ShareSession.id)
        )
    ).scalar_one_or_none()
    if live is None:
        await session.rollback()
        raise SessionNotLive
    # received_at: this server's clock, the one `latest` compares it with. Set by name: the
    # column's default would only apply to a new row, not to the update of a kept one.
    values = {**body.model_dump(), "received_at": now}
    await session.execute(
        insert(Location)
        .values(session_id=share_id, **values)
        .on_conflict_do_update(
            index_elements=["session_id", "mocked"],  # real and mock fixes never replace each other
            set_=values,
            # Out-of-order delivery must never replace a newer fix with an older one.
            where=Location.recorded_at < body.recorded_at,
        )
    )
    await session.commit()
    return seen_before is None


async def latest(session: AsyncSession, share_id: uuid.UUID) -> SessionLocationOut:
    """The latest real fix and, kept apart, the latest mock-location fix (if any)."""
    rows = (
        (
            await session.execute(
                select(Location)
                .where(Location.session_id == share_id)
                .execution_options(populate_existing=True)
            )
        )
        .scalars()
        .all()
    )
    now = datetime.now(UTC)
    by_kind = {
        loc.mocked: LocationOut(
            lat=loc.lat,
            lng=loc.lng,
            accuracy_m=loc.accuracy_m,
            recorded_at=loc.recorded_at,
            # By when the server last heard from the device, not by the device's own clock:
            # a phone running slow would otherwise look paused while it shares live.
            stale=now - loc.received_at > STALE_AFTER,
        )
        for loc in rows
    }
    return SessionLocationOut(
        session_id=share_id, location=by_kind.get(False), mocked_location=by_kind.get(True)
    )


async def log_access(
    session: AsyncSession, share_id: uuid.UUID, viewer_id: uuid.UUID, channel: AccessChannel
) -> None:
    """One row per visit, not per read: a follower's screen reads every few seconds, and a row
    each time would push everyone else out of the sharer's "Who looked" list. `viewed_at` is the
    visit's latest read, moved forward at most once per TOUCH_EVERY. Ages use the database
    clock, the one `viewed_at` is written with. Two first reads at the same moment can both
    add a row; that is one extra line, not worth a lock."""
    newest = (
        await session.execute(
            select(AccessLog.id, func.now() - AccessLog.viewed_at)
            .where(
                AccessLog.session_id == share_id,
                AccessLog.viewer_id == viewer_id,
                AccessLog.channel == channel,
            )
            .order_by(AccessLog.viewed_at.desc(), AccessLog.id.desc())
            .limit(1)
        )
    ).first()
    if newest is None or newest[1] > VISIT_GAP:
        session.add(AccessLog(session_id=share_id, viewer_id=viewer_id, channel=channel))
    elif newest[1] >= TOUCH_EVERY:
        await session.execute(
            update(AccessLog).where(AccessLog.id == newest[0]).values(viewed_at=func.now())
        )
    else:
        return  # this visit's time is fresh enough: nothing to write
    await session.commit()


async def access_log(
    session: AsyncSession, share_id: uuid.UUID, limit: int = 200
) -> list[AccessLogEntry]:
    admin = aliased(User)
    rows = await session.execute(
        select(AccessLog, ShareViewer, User.name, admin.name)
        .outerjoin(ShareViewer, ShareViewer.id == AccessLog.viewer_id)
        .outerjoin(User, User.id == ShareViewer.viewer_user_id)
        .outerjoin(admin, admin.id == AccessLog.admin_id)
        .where(AccessLog.session_id == share_id)
        .order_by(AccessLog.viewed_at.desc(), AccessLog.id.desc())
        .limit(limit)
    )
    out = []
    for entry, viewer, name, admin_name in rows:
        if viewer is None:  # an admin, following up a late-return escalation
            out.append(
                AccessLogEntry(
                    viewer_id=None,
                    viewer_name=f"{admin_name or 'An admin'} (hostel office)",
                    kind="admin",
                    channel=entry.channel.value,
                    viewed_at=entry.viewed_at,
                )
            )
            continue
        out.append(
            AccessLogEntry(
                viewer_id=viewer.id,
                viewer_name=name if viewer.viewer_user_id else (viewer.guest_label or "Guest"),
                kind="user" if viewer.viewer_user_id else "guest",
                contact=viewer.is_contact,
                channel=entry.channel.value,
                viewed_at=entry.viewed_at,
            )
        )
    return out
