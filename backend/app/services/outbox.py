"""The alert outbox: alerts are saved with the change that causes them and sent after it.

Before this, late alerts and escalation messages were sent after the sweep's commit from
memory: a crash, a restart or a failed send lost them. Now every alert is a row in
`alert_outbox`, written in the same transaction as its cause (the outing marked late, the
escalation opened, the help request saved), so it exists exactly when its cause does.

Sending (`deliver`), after the commit, by the sweep every 30 s and, for alerts a person just
caused (help, a notice), straight away as a background task:
- One row at a time is claimed with FOR UPDATE SKIP LOCKED and leased for LEASE (its next
  try moves past the lease), so two senders (the sweep and a background task, or two
  instances) never send the same row at once, and a sender that dies mid-send leaves the
  row to be tried again once the lease runs out.
- Order: safety alerts first (urgent pushes and every email-only alert), and within each
  group fresh alerts before retries, then oldest first. A row that keeps failing can't hold
  back the alerts queued after it.
- Push down: after the first push failure (an error, a timeout, or every phone failed) a
  pass stops trying push. Alerts with an email to fall back on (urgent ones, and any on their
  last try) are emailed straight away; the others wait, untried, for the next pass.
- Time budget: a pass stops claiming once BUDGET_SECONDS have passed, and a push still
  waiting for the push service when the budget runs out is cut off (and counts as failed).
- The recipient is checked again when sending, not only when queued: an account turned off
  (or no longer staff, or no longer looking after any hostel the alert is about, for the
  office's alerts; no longer following, for a follower's; no longer a granted viewer of the
  share, for "sharing timed out") gets nothing, and the row is given up with its payload
  emptied. Emails go to the account's
  address now, not the one it had when queued.
- Sent: `sent_at` set and the payload emptied (it can hold an address or a location).
- Failed: tried again after a backoff that doubles from 30 s up to 30 min; after
  MAX_ATTEMPTS it is given up on (`failed_at`, logged as an error), and counted by kind in
  the developer's daily digest and on the status panel (services/error_reports.py,
  api/meta.py).
- Idempotent: each alert has a unique `key`, so enqueuing it twice adds nothing. An email
  carries the key to Resend, which sends one key at most once in 24 hours, so a retry after
  a send whose answer was lost can't arrive twice. Expo push has no such key: a push whose
  answer was lost (timeout) may arrive twice, which beats a lost safety alert.
- Logs name the alert's id, kind and the error's type only: never an address, and never a
  provider's answer (which can quote the address).
- Built when sent: a safe-return contact's email (services/safe_return.py) carries a watch
  link, a bearer secret, so the row holds only the outing's id (`payload["contact"]`), never
  the email, the link or the contact's address. The sender's `contact_mail` builds it from
  the outing at each try, and gives the row up once the contact may no longer have it.

Times are the database's clock (now()), the one the rows are written with.
"""

import hashlib
import logging
import time
import uuid
from collections.abc import Iterable
from dataclasses import asdict, dataclass, replace
from datetime import datetime, timedelta
from typing import Any, Protocol

import anyio
from sqlalchemy import ColumnElement, and_, case, delete, exists, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.email import Email, Mailer
from app.models import (
    AlertOutbox,
    OutboxMode,
    SessionStatus,
    ShareSession,
    ShareViewer,
    User,
    UserRole,
    ViewerStatus,
    WardenHostel,
)
from app.push import PushMessage, PushOutcome, PushSender, has_app, push_devices
from app.security.rate_limit import Limit, RateLimited, RateLimiter
from app.services.staff import EVERY_HOSTEL

logger = logging.getLogger(__name__)

LEASE = timedelta(minutes=2)  # longer than one send can take (push: ~33 s at worst)
FIRST_RETRY = timedelta(seconds=30)
MAX_RETRY = timedelta(minutes=30)
MAX_ATTEMPTS = 8  # about an hour of tries in all
# Sent rows (and given-up ones) are kept this long for troubleshooting, then deleted.
KEEP_DONE = timedelta(days=7)
# The two ways a row is given up on without a delivery failure (`last_error`); any other
# given-up row failed every try.
CANCELLED = "cancelled"
NO_LONGER_ELIGIBLE = "recipient no longer eligible"
OVER_NOTICE_BUDGET = "notice email budget used up"
# Email-only kinds that are safety mail, never counted (NoticeBudget): an escalation, Help to a
# contact, the office's own error digest (services/error_reports.py, at most one a period), and
# the old address told of an email change (only staff can make one). Any other email-only kind
# is account mail, counted (NoticeBudget.take_account_mail): decided by kind, so a new kind is
# counted until it is named here.
SAFETY_EMAIL_KINDS = frozenset({"escalation", "help_contact", "error_digest", "email_changed"})
# Account mail ("your password was changed"): a user can trigger it again and again, so it is
# sign-in email, counted in the same service-wide budget as sign-up codes and resets
# (settings.auth_emails_per_day), which keeps the provider's headroom for safety email
# (config.py), and at most this many a day for one account.
ACCOUNT_MAIL_PER_ACCOUNT_PER_DAY = 3
# The scope api/auth.py's _email_budgets counts every sign-in email in, the whole service's.
SIGN_IN_EMAIL_SCOPE = "email:all"
# One pass stops claiming after this, and cuts off a push still waiting then, so a dead push
# service can't hold the sweep (whose health check goes stale after 90 s); the rest wait for
# the next pass. An email in progress finishes (its own timeout is 15 s).
BUDGET_SECONDS = 20.0


def backoff(attempts: int) -> timedelta:
    """The wait after the `attempts`-th failed try: 30 s, 1 min, 2 min ... at most 30 min."""
    return min(FIRST_RETRY * 2 ** max(attempts - 1, 0), MAX_RETRY)


class ContactMail(Protocol):
    """Builds a safe-return contact's email when it is sent (services/safe_return.py), from
    the row's kind and its `payload["contact"]`. None: the contact may no longer have it."""

    async def __call__(
        self, sessionmaker: async_sessionmaker[AsyncSession], kind: str, spec: dict[str, str]
    ) -> Email | None: ...


async def enqueue(
    session: AsyncSession,
    *,
    key: str,
    kind: str,
    mode: OutboxMode,
    user_id: uuid.UUID | None = None,
    push: PushMessage | None = None,
    email: Email | None = None,
    staff_only: bool = False,
    hostels: Iterable[uuid.UUID | None] | None = None,
    follows: uuid.UUID | None = None,
    viewer_of: uuid.UUID | None = None,
    contact: dict[str, str] | None = None,
) -> int | None:
    """Adds an alert to the caller's transaction (sent once that commits). Returns its id, or
    None if an alert with this key was already queued. `staff_only`: the office's alert, sent
    only while the recipient is still staff. `hostels` (with `staff_only`): the hostels of the
    students the alert is about, None for a student with no hostel; it is sent only while the
    recipient still looks after one of them, as every-hostel staff or as its warden (a student
    with no hostel has every-hostel staff only). Left out, the hostel isn't checked.
    `follows`: a follower's alert, sent only while the recipient still follows this student's
    live share. `viewer_of`: about that share (a share that just ended), sent only while the
    recipient is still a granted viewer of it. `contact` (email only, no account, instead of
    `email`): what a ContactMail builds the email from when it is sent; ids only, never an
    address or a link."""
    payload: dict[str, Any] = {}
    if contact is not None:
        if mode is not OutboxMode.EMAIL or user_id is not None or email is not None:
            raise ValueError("a contact email is email only, built when sent, with no account")
        payload["contact"] = dict(contact)
    if push is not None:
        payload["push"] = asdict(push)
    if email is not None:
        payload["email"] = {
            "to": email.to,
            "subject": email.subject,
            "body": email.body,
            "html": email.html,
        }
    if staff_only:
        payload["staff_only"] = True
        if hostels is not None:
            # Always a list once given, even an empty one ("no hostel"): a row without the key
            # was queued before hostels were saved, and is sent without this check.
            payload["hostels"] = sorted({str(h) for h in hostels if h is not None})
    if follows is not None:
        payload["follows"] = str(follows)
    if viewer_of is not None:
        payload["viewer_of"] = str(viewer_of)
    if mode is not OutboxMode.EMAIL and (user_id is None or push is None):
        raise ValueError("a push alert needs a user and a message")
    if mode is not OutboxMode.PUSH and email is None and contact is None:
        raise ValueError("an email alert needs an email")
    if (staff_only or follows is not None or viewer_of is not None) and user_id is None:
        raise ValueError("a recipient check needs the recipient")
    return await session.scalar(
        insert(AlertOutbox)
        .values(key=key[:200], kind=kind, mode=mode, user_id=user_id, payload=payload)
        .on_conflict_do_nothing(index_elements=[AlertOutbox.key])
        .returning(AlertOutbox.id)
    )


async def cancel(session: AsyncSession, key_prefixes: Iterable[str]) -> int:
    """Gives up the unsent alerts whose key starts with one of these, emptying their payload
    (the caller commits). Returns how many."""
    prefixes = list(key_prefixes)
    if not prefixes:
        return 0
    result = await session.execute(
        update(AlertOutbox)
        .where(
            AlertOutbox.sent_at.is_(None),
            AlertOutbox.failed_at.is_(None),
            or_(*(AlertOutbox.key.startswith(p, autoescape=True) for p in prefixes)),
        )
        .values(failed_at=func.now(), payload={}, last_error=CANCELLED)
    )
    return result.rowcount


@dataclass(frozen=True)
class _Claimed:
    id: int
    key: str
    kind: str
    mode: OutboxMode
    user_id: uuid.UUID | None
    payload: dict[str, Any]
    attempts: int


class _Retry(Exception):
    """Nothing was delivered that should have been: try again later."""


class _GiveUp(Exception):
    """The recipient may no longer have this alert: never send it."""


class _OverBudget(Exception):
    """A notice email past NoticeBudget: dropped, not retried (the day's share is spent)."""


class NoticeBudget:
    """How many notices may go by email in any 24 hours, from the whole service together.

    The email provider's daily quota (Resend's free plan: 100) is shared with sign-in email
    (its own budget, api/auth.py) and safety email: SAFETY_EMAIL_KINDS, safe-return contacts
    and urgent alerts. Those are never counted here, so a flood of notices a student can
    trigger (share started, contact invites) can't use up what safety email needs (audit run-25
    NV). Past the budget a notice email is dropped; anyone with the app still gets its push.
    Account mail is counted here too, as sign-in email (take_account_mail, audit run-27 NV)."""

    SCOPE = "email:notices"
    ACCOUNT_SCOPE = "email:account"  # one account's account mail

    def __init__(
        self, limiter: RateLimiter, per_day: int, sign_in_per_day: int | None = None
    ) -> None:
        self._limiter = limiter
        self.per_day = per_day
        self.sign_in_per_day = sign_in_per_day  # settings.auth_emails_per_day

    async def take(self) -> list[int]:
        try:
            return await self._limiter.hit_all(
                [(self.SCOPE, "", Limit(max_hits=self.per_day, window_seconds=86_400))]
            )
        except RateLimited:
            raise _OverBudget from None

    async def take_account_mail(self, user_id: uuid.UUID | None) -> list[int]:
        """A place for one account-mail email, from the sign-in budget and the account's."""
        day = 86_400
        keys = []
        if self.sign_in_per_day is not None:
            everyone = Limit(max_hits=self.sign_in_per_day, window_seconds=day)
            keys.append((SIGN_IN_EMAIL_SCOPE, "", everyone))
        if user_id is not None:
            per_account = Limit(max_hits=ACCOUNT_MAIL_PER_ACCOUNT_PER_DAY, window_seconds=day)
            keys.append((self.ACCOUNT_SCOPE, str(user_id), per_account))
        try:
            return await self._limiter.hit_all(keys)
        except RateLimited:
            raise _OverBudget from None

    async def give_back(self, hit_ids: list[int]) -> None:
        await self._limiter.undo(hit_ids)


_URGENT = AlertOutbox.payload["push"]["urgent"].as_boolean().is_(True)
# Email-only alerts are safety mail (escalations, Help to a contact): they go with the urgent.
_SAFETY = or_(AlertOutbox.mode == OutboxMode.EMAIL, _URGENT)
# What can still go while push is down: emails, and push-or-email alerts that would fall back
# to their email (urgent, or on their last try; `attempts` is counted when claimed).
_NEEDS_NO_PUSH = or_(
    AlertOutbox.mode == OutboxMode.EMAIL,
    and_(
        AlertOutbox.mode == OutboxMode.PUSH_OR_EMAIL,
        or_(_URGENT, AlertOutbox.attempts >= MAX_ATTEMPTS - 1),
    ),
)


async def _claim(
    sessionmaker: async_sessionmaker[AsyncSession],
    ids: list[int] | None,
    push_ok: bool = True,
) -> _Claimed | None:
    async with sessionmaker() as session:
        query = (
            select(AlertOutbox)
            .where(
                AlertOutbox.sent_at.is_(None),
                AlertOutbox.failed_at.is_(None),
                AlertOutbox.next_attempt_at <= func.now(),
            )
            .order_by(
                case((_SAFETY, 0), else_=1),
                case((AlertOutbox.attempts == 0, 0), else_=1),  # fresh before retries
                AlertOutbox.id,
            )
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        if ids is not None:
            query = query.where(AlertOutbox.id.in_(ids))
        if not push_ok:
            query = query.where(_NEEDS_NO_PUSH)
        row = await session.scalar(query)
        if row is None:
            return None
        row.attempts += 1
        row.next_attempt_at = func.now() + LEASE
        claimed = _Claimed(
            row.id, row.key, row.kind, row.mode, row.user_id, dict(row.payload), row.attempts
        )
        await session.commit()
        return claimed


@dataclass
class _Pass:
    """One run of `deliver`: when its budget ends, and whether push failed during it."""

    deadline: float
    push_down: bool = False

    def left(self) -> float:
        return max(self.deadline - time.monotonic(), 0.0)


@dataclass(frozen=True)
class _Recipient:
    email: str | None  # the account's address now (None: the address queued, no account)
    has_app: bool


async def _recipient(sessionmaker: async_sessionmaker[AsyncSession], row: _Claimed) -> _Recipient:
    """Checks the recipient again at send time; raises _GiveUp if they may not have it now."""
    if row.user_id is None:
        return _Recipient(None, False)
    async with sessionmaker() as session:
        user = await session.get(User, row.user_id)
        if user is None or user.deactivated_at is not None:
            raise _GiveUp
        if row.payload.get("staff_only") and user.role == UserRole.STUDENT:
            raise _GiveUp
        hostels = row.payload.get("hostels")
        if row.payload.get("staff_only") and hostels is not None and user.role not in EVERY_HOSTEL:
            # The rule of staff.claim_is_live: a warden of one of the alert's hostels.
            covers = user.role == UserRole.WARDEN and await session.scalar(
                select(
                    exists().where(
                        WardenHostel.user_id == user.id,
                        WardenHostel.hostel_id.in_([uuid.UUID(h) for h in hostels]),
                    )
                )
            )
            if not covers:
                raise _GiveUp
        follows = row.payload.get("follows")
        if follows is not None:
            still = await session.scalar(
                select(
                    exists().where(
                        ShareViewer.viewer_user_id == user.id,
                        ShareViewer.status == ViewerStatus.GRANTED,
                        ShareSession.id == ShareViewer.session_id,
                        ShareSession.sharer_id == uuid.UUID(follows),
                        ShareSession.status == SessionStatus.ACTIVE,
                        ShareSession.ends_at > func.now(),
                    )
                )
            )
            if not still:
                raise _GiveUp
        viewer_of = row.payload.get("viewer_of")
        if viewer_of is not None:
            granted = await session.scalar(
                select(
                    exists().where(
                        ShareViewer.viewer_user_id == user.id,
                        ShareViewer.session_id == uuid.UUID(viewer_of),
                        ShareViewer.status == ViewerStatus.GRANTED,
                    )
                )
            )
            if not granted:
                raise _GiveUp
        return _Recipient(user.email, await has_app(session, user.id))


def _email(row: _Claimed, to: str | None) -> Email:
    e = row.payload["email"]
    key = row.key
    if to is not None and to != e["to"]:
        # A new address is a new message: Resend refuses a key it saw with another payload.
        key = f"{row.key}:{hashlib.sha256(to.encode()).hexdigest()[:12]}"
    return Email(to or e["to"], e["subject"], e["body"], e.get("html"), idempotency_key=key)


async def _push(
    sessionmaker: async_sessionmaker[AsyncSession],
    sender: PushSender,
    row: _Claimed,
    message: PushMessage,
    run: _Pass,
) -> PushOutcome | None:
    """The push, cut off when the pass's budget ends. None (and push marked down for the rest
    of the pass) when the push service failed: an error, a timeout, or every phone failed."""
    assert row.user_id is not None
    outcome: PushOutcome | None = None
    with anyio.move_on_after(run.left()) as scope:
        try:
            outcome = await push_devices(sessionmaker, sender, row.user_id, message)
        except Exception as e:
            logger.warning("push for alert %s failed (%s)", row.id, type(e).__name__)
    if scope.cancelled_caught:
        logger.warning("push for alert %s ran past the time budget", row.id)
    if outcome is None or (outcome.failed and not outcome.accepted):
        run.push_down = True
        return None
    return outcome


async def _send(
    sessionmaker: async_sessionmaker[AsyncSession],
    sender: PushSender,
    mailer: Mailer,
    row: _Claimed,
    run: _Pass,
    notices: NoticeBudget | None = None,
    contact_mail: ContactMail | None = None,
) -> None:
    """Delivers one alert; raises _Retry (or any error) when it should be tried again, _GiveUp
    when it must not be sent at all, and _OverBudget when a notice email is past `notices`."""
    if (spec := row.payload.get("contact")) is not None:  # safety mail: never counted
        if contact_mail is None:
            # A sender without the builder (no code pepper) leaves it for one that has it.
            raise _Retry("no contact mail builder")
        built = await contact_mail(sessionmaker, row.kind, spec)
        if built is None:
            raise _GiveUp
        # The email is built again at each try and can differ (the student edited their name
        # or phone): then it is a new message, as Resend refuses a key it saw with another
        # payload.
        digest = hashlib.sha256(f"{built.to}\n{built.subject}\n{built.body}".encode()).hexdigest()
        await mailer.send(replace(built, idempotency_key=f"{row.key}:{digest[:12]}"))
        return
    to = await _recipient(sessionmaker, row)
    if row.mode is OutboxMode.EMAIL:
        if row.kind in SAFETY_EMAIL_KINDS or notices is None:  # safety mail: never counted
            await mailer.send(_email(row, to.email))
            return
        hits = await notices.take_account_mail(row.user_id)
        try:
            await mailer.send(_email(row, to.email))
        except Exception:
            await notices.give_back(hits)  # not sent: its place goes back
            raise
        return
    message = PushMessage.from_saved(row.payload["push"])

    async def email_it() -> None:
        """Urgent alerts are safety mail; any other email is a notice, within `notices`."""
        if message.urgent or notices is None:
            await mailer.send(_email(row, to.email))
            return
        hits = await notices.take()
        try:
            await mailer.send(_email(row, to.email))
        except Exception:
            await notices.give_back(hits)  # not sent: its place goes back
            raise

    # A safety message must not wait out the retries while push is down, and an alert on its
    # last try is better emailed than lost.
    fallback = row.mode is OutboxMode.PUSH_OR_EMAIL and (
        message.urgent or row.attempts >= MAX_ATTEMPTS
    )
    if row.mode is OutboxMode.PUSH_OR_EMAIL and not to.has_app:
        await email_it()  # website only (e.g. an iPhone): email
        return
    outcome = None if run.push_down else await _push(sessionmaker, sender, row, message, run)
    if outcome is not None and outcome.accepted:
        return
    if outcome is None:  # the push service failed, now or earlier in this pass
        if not fallback:
            raise _Retry("push failed")
        await email_it()
        return
    # Nothing failed and no phone took it: every phone gone, or muted on all of them.
    if row.mode is OutboxMode.PUSH_OR_EMAIL and message.urgent:
        # A safety message must land somewhere; urgent ones ignore muting, so no phone took
        # it.
        await mailer.send(_email(row, to.email))
    # Otherwise: muted on every phone (their choice), or every phone gone. Done.


async def _finish(
    sessionmaker: async_sessionmaker[AsyncSession],
    row: _Claimed,
    error: str | None,
    given_up: bool = False,
    reason: str = NO_LONGER_ELIGIBLE,  # why it was given up
) -> str:
    async with sessionmaker() as session:
        if given_up:
            values: dict[str, Any] = {
                "failed_at": func.now(),
                "payload": {},
                "last_error": reason,
            }
            outcome = "dropped"
            logger.info("dropped alert %s (%s): %s", row.id, row.kind, reason)
        elif error is None:
            values = {"sent_at": func.now(), "payload": {}, "last_error": None}
            outcome = "sent"
        elif row.attempts >= MAX_ATTEMPTS:
            values = {"failed_at": func.now(), "payload": {}, "last_error": error[:200]}
            outcome = "failed"
            logger.error(
                "gave up on alert %s (%s, %s) after %d tries", row.id, row.kind, error, row.attempts
            )
        else:
            values = {
                "next_attempt_at": func.now() + backoff(row.attempts),
                "last_error": error[:200],
            }
            outcome = "retry"
        # Only while this sender still holds the row: one cancelled meanwhile stays cancelled,
        # and one claimed again after the lease ran out (attempts moved on) is the new holder's.
        await session.execute(
            update(AlertOutbox)
            .where(
                AlertOutbox.id == row.id,
                AlertOutbox.sent_at.is_(None),
                AlertOutbox.failed_at.is_(None),
                AlertOutbox.attempts == row.attempts,
            )
            .values(values)
        )
        await session.commit()
    return outcome


@dataclass(frozen=True)
class Delivery:
    sent: int = 0
    retrying: int = 0
    failed: int = 0
    # The recipient may no longer have it (turned off, no longer following), or a notice email
    # was past the day's NoticeBudget.
    dropped: int = 0


async def deliver(
    sessionmaker: async_sessionmaker[AsyncSession],
    sender: PushSender | None,
    mailer: Mailer | None,
    ids: list[int] | None = None,
    budget: float = BUDGET_SECONDS,
    *,
    notices: NoticeBudget | None = None,
    contact_mail: ContactMail | None = None,
) -> Delivery:
    """Sends due alerts (only `ids`, when given), one claimed row at a time, until none is
    due or the time budget is spent. Safe to run from several places at once. Without a
    sender or a mailer (some tests), nothing is sent: the rows wait. Notice emails count
    against `notices` (the app's app.state.notice_budget); without it, they are not capped.
    `contact_mail` builds the safe-return contact's emails; without it, those rows are tried
    again later."""
    if sender is None or mailer is None or ids == []:
        return Delivery()
    counts = {"sent": 0, "retry": 0, "failed": 0, "dropped": 0}
    run = _Pass(time.monotonic() + budget)
    while run.left() > 0:
        row = await _claim(sessionmaker, ids, push_ok=not run.push_down)
        if row is None:
            break
        error: str | None = None
        given_up = False
        reason = NO_LONGER_ELIGIBLE
        try:
            await _send(sessionmaker, sender, mailer, row, run, notices, contact_mail)
        except _GiveUp:
            given_up = True
        except _OverBudget:
            given_up, reason = True, OVER_NOTICE_BUDGET
        except _Retry as e:
            error = str(e)
        except Exception as e:
            # The type only: a message (or a traceback's) may quote an address or a
            # provider's answer.
            error = type(e).__name__
            logger.error("alert %s (%s, %s) failed: %s", row.id, row.kind, row.mode, error)
        counts[await _finish(sessionmaker, row, error, given_up, reason)] += 1
    return Delivery(counts["sent"], counts["retry"], counts["failed"], counts["dropped"])


def _undelivered(since: datetime | None) -> ColumnElement[bool]:
    """Given up after MAX_ATTEMPTS failed tries (not cancelled, not dropped)."""
    given_up = and_(
        AlertOutbox.failed_at.is_not(None),
        AlertOutbox.last_error.not_in([CANCELLED, NO_LONGER_ELIGIBLE, OVER_NOTICE_BUDGET]),
    )
    return given_up if since is None else and_(given_up, AlertOutbox.failed_at >= since)


async def given_up_by_kind(session: AsyncSession, since: datetime) -> list[tuple[str, int]]:
    """Alerts that could not be delivered since `since`: (kind, how many), most first. Kinds
    only: never a recipient (for the digest)."""
    n = func.count(AlertOutbox.id)
    rows = await session.execute(
        select(AlertOutbox.kind, n)
        .where(_undelivered(since))
        .group_by(AlertOutbox.kind)
        .order_by(n.desc(), AlertOutbox.kind)
    )
    return [(kind, count) for kind, count in rows.all()]


async def undelivered_count(session: AsyncSession) -> int:
    """Alerts given up on that are still kept (KEEP_DONE), for the status panel."""
    return await session.scalar(select(func.count(AlertOutbox.id)).where(_undelivered(None))) or 0


async def delete_old(session: AsyncSession) -> int:
    """Rows sent or given up on more than KEEP_DONE ago (the sweep's housekeeping)."""
    cutoff = func.now() - KEEP_DONE
    result = await session.execute(
        delete(AlertOutbox).where(or_(AlertOutbox.sent_at < cutoff, AlertOutbox.failed_at < cutoff))
    )
    return result.rowcount
