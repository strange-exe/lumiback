"""Periodic sweep: persist expiry, delete expired locations, notify live viewers, tidy up.

Correctness never depends on this job: can_view() checks `ends_at` on every read and send.
The sweep makes expiry visible in the database, enforces data minimization (no location is
kept for an ended session), and closes idle WebSocket viewers whose sharer stopped sending.
Every statement is idempotent, so running several instances at once is safe.

One sweep commits three times: ended shares and their locations first, then the alerts, then
the housekeeping deletes. Each alert family and each delete runs in a savepoint of its own
(_step), so a step that fails is undone and reported alone and tried again next sweep; it can
never keep an ended share's location stored or stop the late alerts. Every statement picks
its rows by their state, never by "this sweep", so whatever a failed or interrupted sweep
left is picked up by the next one.
"""

import asyncio
import logging
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import Delete, Update, and_, case, delete, func, or_, select, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.email import Mailer
from app.models import (
    AccessLog,
    AdminAudit,
    BoardPost,
    CampusSettings,
    Escalation,
    GateScan,
    HelpRequest,
    HomeLeave,
    IdempotentRequest,
    Location,
    Outing,
    OutingRequest,
    PushToken,
    RefreshToken,
    SessionStatus,
    ShareCode,
    ShareSession,
    ShareSource,
    User,
)
from app.push import PushSender, ReceiptCheck, check_receipts
from app.realtime import AccessChanged, Hub
from app.security.rate_limit import delete_old_hits
from app.services import (
    account_links,
    alerts,
    error_reports,
    escalations,
    followers,
    gates,
    idempotency,
    leaving,
    outbox,
    safe_return,
    verification,
)
from app.services.outbox import Delivery
from app.services.rules import IST

logger = logging.getLogger(__name__)

INTERVAL_SECONDS = 30.0
# The first sweep waits this long after start-up, so the request that woke a sleeping server
# (Render's free plan) gets the first database connection instead of queueing behind the sweep.
# Well inside SweepHealth's grace (STALE_AFTER_SWEEPS intervals from start-up).
FIRST_SWEEP_DELAY_SECONDS = 5.0
KEEP_SPENT_CODES = timedelta(days=1)
KEEP_DEAD_REFRESH_TOKENS = timedelta(days=7)
# A tab-live share ends once the sharer's tab stops checking in (closed, crashed, phone locked).
# The page also stops the share when the tab closes; this is the fallback when that never arrives.
# Generous enough to ride out a background tab's throttled timers.
TAB_IDLE = timedelta(minutes=5)
# A tab that said it was closing and never said it stayed (services/leaving.py): the API ends
# its share on a timer; this is for a timer lost to a restart. Settings.tab_leave_grace_seconds.
TAB_LEAVE_GRACE = timedelta(seconds=30)
# App shares report from a background service; if it stops (app killed, phone off) for this long,
# the share ends. Longer than tabs: Android may batch updates while the phone sleeps.
APP_IDLE = timedelta(minutes=15)
DEFAULT_SCAN_RETENTION_DAYS = 180
# Fixed periods (owner decision, 2026-11-05; the privacy page states them).
KEEP_ADMIN_AUDIT = timedelta(days=365)
# The app re-registers its push token on every start, so a token unseen this long belongs to a
# phone that no longer runs Lumiback (uninstalled, reset, or replaced).
KEEP_UNSEEN_PUSH_TOKENS = timedelta(days=90)
# A help request's location fix is for the night it was sent, not for the record.
KEEP_HELP_FIX = timedelta(days=1)
# A hostel board post, counted from when it ended or was withdrawn, whichever came first; its
# hostels and seen rows go with it (the privacy page states it).
KEEP_BOARD_POSTS = timedelta(days=180)
# Sweep steps (_step) whose failure keeps /health from counting the sweep as a good one: the
# late alert and the escalation are what the sweep is for. Any other failed step is reported
# on the Errors page and in the digest only.
SAFETY_STEPS = frozenset({"late alerts", "escalations", "escalation follow-ups"})


@dataclass(frozen=True)
class SweepResult:
    expired_sessions: list[uuid.UUID]
    closed_tabs: list[uuid.UUID]
    deleted_codes: int
    deleted_refresh_tokens: int
    deleted_rate_limit_hits: int
    deleted_pending_signups: int = 0
    overdue_notified: int = 0
    deleted_scans: int = 0
    escalated: int = 0
    deleted_views: int = 0
    deleted_requests: int = 0
    deleted_escalations: int = 0
    deleted_detached_outings: int = 0  # deleted accounts' outings past the retention period
    deleted_leaves: int = 0  # home leaves no outing used past the period, or left by a purge
    deleted_audit: int = 0
    deleted_push_tokens: int = 0
    push_receipts: ReceiptCheck = ReceiptCheck()
    followed_up: int = 0  # unclaimed escalations re-alerted or handed to the head wardens
    reminded_requests: int = 0  # pending requests reminded or sent to a backup approver
    leave_swept: int = 0  # home leaves expired, reminded or chased (alerts.leave_sweep)
    alerts: Delivery = Delivery()  # what the outbox sent this sweep
    deleted_alerts: int = 0
    deleted_help: int = 0
    deleted_error_reports: int = 0
    error_digest_queued: bool = False
    deleted_board_posts: int = 0
    deleted_request_keys: int = 0  # Idempotency-Key answers a day old (services/idempotency.py)
    # Steps that failed and were undone alone (_step); each is tried again next sweep.
    failed_steps: tuple[str, ...] = ()


class SweepHealth:
    """When the sweep last finished, for GET /health.

    The sweep sends late alerts and escalations, and a failing one only writes a log line.
    This lets an outside pinger notice: the sweep is "stale" once `STALE_AFTER_SWEEPS`
    intervals pass without a successful run. Counting starts at start-up, so a fresh process
    gets the same grace before its first sweep. A hung sweep goes stale too, since it never
    finishes. Monotonic clock: a wall-clock jump must not fake a stale or a fresh sweep.
    """

    STALE_AFTER_SWEEPS = 3

    def __init__(
        self, interval: float = INTERVAL_SECONDS, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self._clock = clock
        self._stale_after = interval * self.STALE_AFTER_SWEEPS
        self._last_ok = clock()  # start-up counts as the baseline (the grace period)

    def mark_ok(self) -> None:
        self._last_ok = self._clock()

    def status(self) -> str:
        return "stale" if self._clock() - self._last_ok > self._stale_after else "ok"


async def _step[T](
    sessionmaker: async_sessionmaker[AsyncSession],
    session: AsyncSession,
    name: str,
    work: Callable[[], Awaitable[T]],
    default: T,
    failed: list[str],
) -> T:
    """One sweep step in a savepoint of its own: a failure is logged, reported and undone
    alone, and the step is tried again next sweep. Returns `default` then, and adds `name` to
    `failed`. A lost connection (or a savepoint that couldn't be undone) is not one step's
    failure: it is raised, and the sweep fails as a whole."""
    try:
        async with session.begin_nested():
            return await work()
    except Exception as e:
        if not session.is_active or (isinstance(e, DBAPIError) and e.connection_invalidated):
            raise
        logger.exception("sweep step %s failed", name)
        await error_reports.record_server(sessionmaker, e, f"sweep: {name}")
        failed.append(name)
        return default


async def _retention_days(session: AsyncSession) -> int:
    """How many days the campus keeps its records (Admin > Settings); the default while no
    settings row exists. A read that fails raises: it must never pass for the default."""
    days = await session.scalar(select(CampusSettings.scan_retention_days))
    return days or DEFAULT_SCAN_RETENTION_DAYS


async def _error_upkeep(
    sessionmaker: async_sessionmaker[AsyncSession],
    session: AsyncSession,
    now: datetime,
    digest_to: str | None,
    web_url: str,
) -> tuple[int, int | None]:
    """Error reports: kept 30 days after the error was last seen; the day's digest (once per
    IST day, only with errors to report) goes out through the outbox. In a savepoint of its
    own: a failure here is logged and undone alone, never taking the sweep's late alerts and
    escalations down with it. Returns (reports deleted, the digest's outbox id or None)."""
    try:
        async with session.begin_nested():
            old = await error_reports.delete_old(session, now)
            digest = await error_reports.queue_digest(session, now, digest_to, web_url)
    except Exception as e:
        logger.exception("error report upkeep failed")  # tried again next sweep
        await error_reports.record_server(sessionmaker, e, "sweep: error report upkeep")
        return 0, None
    return old, digest


async def _leave_upkeep(
    sessionmaker: async_sessionmaker[AsyncSession],
    session: AsyncSession,
    now: datetime,
    timings: alerts.Timings,
    web_url: str,
) -> int:
    """Home leave's expiry and reminders (alerts.leave_sweep), each step in a savepoint of its
    own: a failure is logged and undone alone, never taking the other steps or the late alerts
    and escalations (a late leave's included) down with it. Returns how many leaves it acted
    on."""
    failed: list[tuple[str, Exception]] = []
    campus = None
    try:
        async with session.begin_nested():
            campus = await session.get(CampusSettings, 1)
    except Exception as e:  # every step still runs; expiry news only drops "Book again"
        failed.append(("settings", e))
    done = await alerts.leave_sweep(
        session,
        now,
        timings,
        web_url,
        enabled=bool(campus and campus.leave_enabled),
        failed=failed,
    )
    for step, e in failed:  # each tried again next sweep
        logger.error("home leave %s failed", step, exc_info=e)
        await error_reports.record_server(sessionmaker, e, f"sweep: home leave {step}")
    return done


async def sweep(
    sessionmaker: async_sessionmaker[AsyncSession],
    hub: Hub,
    push: PushSender | None = None,
    mailer: Mailer | None = None,
    web_url: str = "",
    # The code pepper: safe-return watch links. Without it the contacts' queued emails wait.
    pepper: str | None = None,
    *,
    digest_to: str | None = None,  # ERROR_DIGEST_EMAIL: the daily error digest (none without)
    leave_grace: timedelta = TAB_LEAVE_GRACE,
    notices: outbox.NoticeBudget | None = None,  # the app's daily cap on notice email
) -> SweepResult:
    now = datetime.now(UTC)
    failed: list[str] = []
    async with sessionmaker() as session:

        async def step[T](name: str, work: Callable[[], Awaitable[T]], default: T) -> T:
            return await _step(sessionmaker, session, name, work, default, failed)

        async def deleted(name: str, statement: Delete | Update) -> int:
            """Runs one housekeeping statement as a step; how many rows it touched."""

            async def run() -> int:
                return (await session.execute(statement)).rowcount

            return await step(name, run, 0)

        # Stage 1, data minimisation: ended shares and their locations, committed on their own.
        expired = list(
            (
                await session.execute(
                    update(ShareSession)
                    .where(ShareSession.status == SessionStatus.ACTIVE, ShareSession.ends_at <= now)
                    .values(status=SessionStatus.ENDED, ended_at=now, ended_reason="expired")
                    .returning(ShareSession.id)
                )
            ).scalars()
        )
        # Tabs that said they were leaving and never stayed (a restart lost their timer): ended
        # as the timer would have, a closed tab like Stop, so nobody is told it timed out.
        left_tabs = list(
            (
                await session.execute(
                    update(ShareSession)
                    .where(
                        ShareSession.status == SessionStatus.ACTIVE,
                        leaving.left_before(now - leave_grace),
                    )
                    .values(status=SessionStatus.ENDED, ended_at=now, ended_reason="tab_closed")
                    .returning(ShareSession.id)
                )
            ).scalars()
        )
        last_seen = func.coalesce(ShareSession.sharer_seen_at, ShareSession.created_at)
        closed_tabs = list(
            (
                await session.execute(
                    update(ShareSession)
                    .where(
                        ShareSession.status == SessionStatus.ACTIVE,
                        or_(
                            and_(
                                ShareSession.source == ShareSource.TAB_LIVE,
                                last_seen < now - TAB_IDLE,
                            ),
                            and_(
                                ShareSession.source == ShareSource.APP, last_seen < now - APP_IDLE
                            ),
                        ),
                    )
                    .values(
                        status=SessionStatus.ENDED,
                        ended_at=now,
                        ended_reason=case(
                            (ShareSession.source == ShareSource.TAB_LIVE, "tab_closed"),
                            else_="device_quiet",
                        ),
                    )
                    .returning(ShareSession.id)
                )
            ).scalars()
        )
        if ended := expired + closed_tabs + left_tabs:
            await session.execute(delete(Location).where(Location.session_id.in_(ended)))
            # An expired safe-return share: its contact gets nothing more, so forget them.
            await safe_return.forget_address(session, ended)

            async def timed_out_notices() -> None:
                # Shares that ended on their own while the sharer is still out: their
                # followers are told "sharing timed out" (queued here, sent after the commit).
                out = await session.execute(
                    select(ShareSession.id, User)
                    .join(User, User.id == ShareSession.sharer_id)
                    .join(
                        Outing,
                        and_(
                            Outing.student_id == ShareSession.sharer_id,
                            Outing.returned_at.is_(None),
                        ),
                    )
                    .where(ShareSession.id.in_(expired + closed_tabs))
                )
                for share_id, sharer in out.all():
                    await followers.timed_out(session, sharer, share_id, now, web_url)

            # A notice that can't be queued never keeps a share live or its location stored.
            await step("timed-out notices", timed_out_notices, None)
        await session.commit()  # stage 1: nothing below can undo an expiry
        closed_tabs += left_tabs  # one count of closed tabs, however they ended
        # Now, not at the end: a later failure must not leave viewers of an ended share
        # untold (the next sweep only tells of the shares it ends itself). After the commit:
        # subscribers see committed state. Together, so stalled viewers cost the alerts
        # below one delivery timeout in all (api/ws.py), not one per share.
        await asyncio.gather(*(hub.publish(AccessChanged(s)) for s in expired + closed_tabs))

        # Stage 2. Alerts go into the outbox with the change that causes them and are sent
        # after the commit, so a failed send or a crash can't lose one (services/outbox.py).
        # The safe-return contacts of late students are queued with them (the row holds no
        # link or address). Each family marks and queues in one savepoint: together or not.
        late = await step("late alerts", lambda: alerts.late_alerts(session, now, web_url), 0)

        async def escalate() -> list[tuple[uuid.UUID, uuid.UUID | None]]:
            opened = await escalations.open_escalations(session, now)
            await alerts.escalation_opened(session, opened, web_url)
            return opened

        opened = await step("escalations", escalate, [])
        loaded: list[alerts.Timings] = []

        async def timings() -> alerts.Timings:
            """Read once, by the first step that gets that far."""
            if not loaded:
                loaded.append(await alerts.timings(session))
            return loaded[0]

        async def follow_up() -> int:
            return await alerts.escalation_follow_ups(session, now, await timings(), web_url)

        async def remind() -> int:
            return await alerts.request_reminders(session, now, await timings(), web_url)

        async def leave_upkeep() -> int:
            return await _leave_upkeep(sessionmaker, session, now, await timings(), web_url)

        followed_up = await step("escalation follow-ups", follow_up, 0)
        reminded = await step("request reminders", remind, 0)
        leave = await step("home leave", leave_upkeep, 0)
        await session.commit()  # stage 2: housekeeping below can't undo an alert

        # Stage 3, housekeeping: each delete alone, so one slow table can't block the others.
        codes = await deleted(
            "spent codes", delete(ShareCode).where(ShareCode.expires_at < now - KEEP_SPENT_CODES)
        )
        tokens = await deleted(
            "dead refresh tokens",
            delete(RefreshToken).where(RefreshToken.expires_at < now - KEEP_DEAD_REFRESH_TOKENS),
        )
        hits = await step("rate limit hits", lambda: delete_old_hits(session, now), 0)
        # Unverified sign-ups, unused set-password links, unused tablet pairing codes.
        pending = await step(
            "pending sign-ups", lambda: verification.delete_expired(session, now), 0
        )
        await step("account links", lambda: account_links.delete_expired(session, now), None)
        await step("kiosk pairings", lambda: gates.delete_expired_pairings(session, now), None)
        # One retention period (Admin > Settings) for the campus records: gate scans, who
        # viewed a share, outing requests, home leaves, and handled late escalations. Open
        # escalations stay until an admin resolves them: deleting one would hide a late student.
        # None: the setting could not be read this sweep. Its deletes are then skipped rather
        # than run on the default, which would delete for good what a campus with a longer
        # period chose to keep. The next sweep reads it again.
        kept_days = await step("retention setting", lambda: _retention_days(session), None)

        async def past_retention(name: str, statement: Callable[[datetime], Delete]) -> int:
            """One delete of records older than the retention period, as a step."""
            if kept_days is None:
                return 0
            return await deleted(name, statement(now - timedelta(days=kept_days)))

        scans = await past_retention(
            "gate scans", lambda cutoff: delete(GateScan).where(GateScan.scanned_at < cutoff)
        )
        views = await past_retention(
            "access log", lambda cutoff: delete(AccessLog).where(AccessLog.viewed_at < cutoff)
        )
        # A request behind an open escalation keeps the contacts the student gave for that
        # outing, which the admin following up needs.
        escalated = (
            select(Outing.id)
            .join(Escalation, Escalation.outing_id == Outing.id)
            .where(Outing.request_id == OutingRequest.id, Escalation.resolved_at.is_(None))
        )
        old_requests = await past_retention(
            "outing requests",
            lambda cutoff: delete(OutingRequest).where(
                OutingRequest.day < cutoff.astimezone(IST).date(), ~escalated.exists()
            ),
        )
        handled = await past_retention(
            "handled escalations",
            lambda cutoff: delete(Escalation).where(
                Escalation.resolved_at.is_not(None), Escalation.created_at < cutoff
            ),
        )
        # A deleted account's outings (with their escalations and corrections, and freeing
        # the request each used) stay with the hostel's record for the same period, counted
        # from the deletion rather than from the trip: the office keeps a full period to
        # answer for any recent outing whenever the account was deleted, and a deletion never
        # shortens what it already had. (A live account's outings aren't purged at all.)
        detached = await past_retention(
            "detached outings",
            lambda cutoff: delete(Outing).where(
                Outing.student_id.is_(None), Outing.detached_at < cutoff
            ),
        )
        # Home leave: one no outing used (declined, cancelled, expired) goes the same period
        # after it closed; one an outing used lives as long as its outing, so a deleted
        # account's goes right after its outing above (a live account's stays).
        used = select(Outing.id).where(Outing.home_leave_id == HomeLeave.id).exists()
        old_leaves = await past_retention(
            "home leaves",
            lambda cutoff: delete(HomeLeave).where(
                ~used, or_(HomeLeave.closed_at < cutoff, HomeLeave.student_id.is_(None))
            ),
        )
        audit = await deleted(
            "admin audit", delete(AdminAudit).where(AdminAudit.at < now - KEEP_ADMIN_AUDIT)
        )
        stale_devices = await deleted(
            "unseen push tokens",
            delete(PushToken).where(PushToken.last_seen_at < now - KEEP_UNSEEN_PUSH_TOKENS),
        )
        # Help requests: the one location fix is kept a day, the request itself like a
        # handled escalation (open ones stay until someone handles them).
        await deleted(
            "help fixes",
            update(HelpRequest)
            .where(HelpRequest.created_at < now - KEEP_HELP_FIX, HelpRequest.lat.is_not(None))
            .values(lat=None, lng=None, accuracy_m=None),
        )
        old_help = await past_retention(
            "help requests",
            lambda cutoff: delete(HelpRequest).where(
                HelpRequest.handled_at.is_not(None), HelpRequest.created_at < cutoff
            ),
        )
        # least() skips a NULL withdrawn_at: then it is when the post ended.
        old_board = await deleted(
            "board posts",
            delete(BoardPost).where(
                func.least(BoardPost.expires_at, BoardPost.withdrawn_at) < now - KEEP_BOARD_POSTS
            ),
        )
        old_keys = await deleted(
            "idempotency keys",
            delete(IdempotentRequest).where(IdempotentRequest.created_at < now - idempotency.KEEP),
        )
        old_alerts = await step("sent alerts", lambda: outbox.delete_old(session), 0)
        old_errors, digest = await _error_upkeep(sessionmaker, session, now, digest_to, web_url)
        await session.commit()

    contact_mail = safe_return.ContactMail(web_url, pepper) if pepper is not None else None
    try:  # this sweep's alerts, and earlier ones waiting for a retry
        delivered = await outbox.deliver(
            sessionmaker, push, mailer, notices=notices, contact_mail=contact_mail
        )
    except Exception as e:
        logger.exception("alert delivery failed")  # the rows stay for the next sweep
        await error_reports.record_server(sessionmaker, e, "sweep: alert delivery")
        delivered = outbox.Delivery()
    receipts = ReceiptCheck()
    if push is not None:
        try:  # last: the alerts above matter more than confirming earlier pushes
            receipts = await check_receipts(sessionmaker, push, now)
        except Exception as e:
            logger.exception("push receipt check failed")  # tickets stay for the next sweep
            await error_reports.record_server(sessionmaker, e, "sweep: push receipts")
    return SweepResult(
        expired,
        closed_tabs,
        codes,
        tokens,
        hits,
        pending,
        overdue_notified=late,
        escalated=len(opened),
        followed_up=followed_up,
        reminded_requests=reminded,
        leave_swept=leave,
        alerts=delivered,
        deleted_alerts=old_alerts,
        deleted_help=old_help,
        deleted_error_reports=old_errors,
        error_digest_queued=digest is not None,
        deleted_scans=scans,
        deleted_views=views,
        deleted_requests=old_requests,
        deleted_escalations=handled,
        deleted_detached_outings=detached,
        deleted_leaves=old_leaves,
        deleted_audit=audit,
        deleted_push_tokens=stale_devices,
        push_receipts=receipts,
        deleted_board_posts=old_board,
        deleted_request_keys=old_keys,
        failed_steps=tuple(failed),
    )


async def run_forever(
    sessionmaker: async_sessionmaker[AsyncSession],
    hub: Hub,
    push: PushSender | None = None,
    mailer: Mailer | None = None,
    web_url: str = "",
    interval: float = INTERVAL_SECONDS,
    health: SweepHealth | None = None,
    pepper: str | None = None,
    digest_to: str | None = None,
    first_delay: float = 0.0,
    leave_grace: timedelta = TAB_LEAVE_GRACE,
    notices: outbox.NoticeBudget | None = None,
) -> None:
    if first_delay > 0:
        await asyncio.sleep(first_delay)
    while True:
        try:
            result = await sweep(
                sessionmaker,
                hub,
                push,
                mailer,
                web_url,
                pepper,
                digest_to=digest_to,
                leave_grace=leave_grace,
                notices=notices,
            )
            # A sweep whose alert steps failed is not a healthy one, even though the rest of
            # it went through: /health must still go stale, so the owner is told.
            if health is not None and not SAFETY_STEPS.intersection(result.failed_steps):
                health.mark_ok()
            if result.expired_sessions or result.closed_tabs:
                logger.info(
                    "ended %d expired and %d idle tab-live share sessions",
                    len(result.expired_sessions),
                    len(result.closed_tabs),
                )
        except asyncio.CancelledError:
            raise
        except Exception as e:
            # Keep sweeping: a transient DB error must not stop expiry housekeeping for good.
            logger.exception("expiry sweep failed")
            await error_reports.record_server(sessionmaker, e, "sweep")
        await asyncio.sleep(interval)
