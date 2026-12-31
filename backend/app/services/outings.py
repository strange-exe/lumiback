"""Outings: check out, return, history, summary.

The outing rules (app/services/rules.py) decide whether a student may go out and when they must
be back; afterwards the return time changes only once, by at most an hour, when the student
says they're running late (app/services/running_late.py). Leaving and returning use the
database clock (a client cannot backdate them). Status is derived: returned if returned_at is
set, overdue if now is past expected_return_at, otherwise out.
"""

import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from sqlalchemy import and_, exists, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    HomeLeave,
    InVia,
    Outing,
    OutingRequest,
    RequestStatus,
    ShareSession,
    User,
    Via,
)
from app.schemas import LeaveBrief, OutingCreateIn, OutingOut, OutingPage, OutingSummary
from app.services import followers, home_leave, requests, rules, safe_return

MIN_AHEAD = rules.MIN_AHEAD


class AlreadyOut(Exception):
    pass


class OnLeave(Exception):
    """mark_return(refuse_leave=True) found a home-leave outing: it ends at the gate or by
    the office's correction, never from the app."""


def status_of(outing: Outing, now: datetime) -> str:
    if outing.returned_at is not None:
        return "returned"
    return "overdue" if now > outing.expected_return_at else "out"


def _minutes(delta: timedelta) -> int:
    return max(0, int(delta.total_seconds() // 60))


def to_out(outing: Outing, now: datetime, leave: LeaveBrief | None = None) -> OutingOut:
    """`leave`: the home leave this outing is (home_leave.briefs, or out_with_leave)."""
    end = outing.returned_at or now
    return OutingOut(
        id=outing.id,
        destination=outing.destination,
        purpose=outing.purpose,
        left_at=outing.left_at,
        expected_return_at=outing.expected_return_at,
        returned_at=outing.returned_at,
        status=status_of(outing, now),  # type: ignore[arg-type]
        late_minutes=_minutes(end - outing.expected_return_at),
        duration_minutes=(
            _minutes(outing.returned_at - outing.left_at) if outing.returned_at else None
        ),
        out_via=outing.out_via.value,
        in_via=outing.in_via.value if outing.in_via else None,
        late_reply=outing.late_reply.value if outing.late_reply else None,
        safe_return_session_id=outing.safe_return_session_id,
        original_return_at=outing.original_return_at,
        running_late_minutes=outing.running_late_minutes,  # type: ignore[arg-type]
        running_late_reason=outing.running_late_reason,
        running_late_at=outing.running_late_at,
        running_late_choices=running_late_choices(outing, now),
        home_leave=leave,
    )


async def out_with_leave(session: AsyncSession, outing: Outing, now: datetime) -> OutingOut:
    """to_out, with the home leave the outing is (if it is one)."""
    found = await home_leave.briefs(session, [outing])
    return to_out(outing, now, found.get(outing.id))


# Running late (services/running_late.py): how much later a student may say they'll be.
RUNNING_LATE_CHOICES = (15, 30, 60)


def running_late_choices(outing: Outing, now: datetime) -> list[int]:
    """What the student may choose now: nothing once back, once used (once per outing), or
    once the late alert is due (by the clock, not only once the sweep has sent it: a sweep
    that is behind must not let the due time move after the alert's moment); and only a move
    that still lands in the future. Never on home leave: its end day moves only by the
    hostel office."""
    if (
        outing.home_leave_id is not None
        or outing.returned_at is not None
        or outing.running_late_at is not None
        or outing.overdue_notified_at is not None
        or now >= outing.expected_return_at + rules.LATE_ALERT_AFTER
    ):
        return []
    return [
        m for m in RUNNING_LATE_CHOICES if outing.expected_return_at + timedelta(minutes=m) > now
    ]


async def _no_request(session: AsyncSession, student_id: uuid.UUID, window: rules.Window) -> str:
    """Why a form day refuses the tap-out, by the state of today's request."""
    later = (
        f" From {rules.clock(window.no_form_from)} you can go out without one."
        if window.no_form_from
        else ""
    )
    latest = await requests.latest_today(session, student_id, window.day)
    status = latest.status if latest else None
    if status is RequestStatus.PENDING:
        return "Your request for today is waiting for the hostel office's approval."
    if status is RequestStatus.DECLINED:
        return "Your request for today was declined. You can send a new one."
    if status is RequestStatus.APPROVED:  # not usable: already used for an outing
        return (
            "You've used today's approved outing. To go out again, ask for another outing in "
            f"Lumiback and tap out once it's approved.{later}"
        )
    return (
        f"{window.label} outings need an approved request. Ask for today's outing in Lumiback "
        f"(Today in the app, Home on the website), then tap out once it's approved.{later}"
    )


async def check_out(
    session: AsyncSession,
    student: User,
    body: OutingCreateIn,
    *,
    gate_id: uuid.UUID | None = None,
    commit: bool = True,
    safe_return_pepper: str | None = None,
) -> Outing:
    """Opens an outing if today's rules allow it (raises rules.Refused otherwise). `gate_id`:
    tapped out at that gate (otherwise logged in the app). `commit=False` leaves the commit to
    the caller, so a gate scan saves atomically. `safe_return_pepper`: also start safe return
    (app/services/safe_return.py) in the same transaction; the caller has checked its limits."""
    now = datetime.now(UTC)
    window = await rules.today_window(session, student, now)
    request = None
    if window.needs_form:
        # Used even in the no-form evening, so an approved request is marked as used.
        request = await requests.usable_today(session, student.id, window.day)
        if request is None and window.form_needed_at(now):
            raise rules.Refused(await _no_request(session, student.id, window))
    expected = rules.return_time(
        window,
        now,
        requested_minutes=request.requested_minutes if request else None,
    )
    outing = Outing(
        student_id=student.id,
        destination=body.destination,
        purpose=body.purpose or (request.purpose if request else None),
        # left_at and returned_at both come from the database clock (server_default /
        # now()), so app/DB clock skew can never make a return look earlier than leaving.
        expected_return_at=expected,
        out_via=Via.GATE if gate_id else Via.SELF,
        out_gate_id=gate_id,
        request_id=request.id if request else None,
        hostel_id=student.hostel_id,  # the hostel now: the record stays with it if they move
    )
    if request is not None:
        request.used_at = now  # frees the student to ask for another outing today
    if safe_return_pepper is not None:
        await safe_return.start(session, outing, student, safe_return_pepper)
    session.add(outing)
    try:
        await session.flush()  # the outing's id, and the one-open-outing check
        if outing.safe_return_session_id is not None:
            # The contact's link email, saved with the outing and sent after the commit.
            await safe_return.queue(session, safe_return.START, outing.id)
        if commit:
            await session.commit()
    except IntegrityError:
        await session.rollback()
        raise AlreadyOut from None
    await session.refresh(outing)  # load left_at set by the database
    return outing


async def current(session: AsyncSession, student_id: uuid.UUID) -> Outing | None:
    return (
        await session.execute(
            select(Outing).where(Outing.student_id == student_id, Outing.returned_at.is_(None))
        )
    ).scalar_one_or_none()


async def rules_in_use(session: AsyncSession, user: User) -> bool:
    """Out now, or a live request today (waiting, or approved and not yet used), or home leave
    waiting, booked or under way: the hostel's rules (return time, maximum, the office that
    approved it) already apply, so moving hostels would change them midway. A used approval
    is spent once its outing is over."""
    if await current(session, user.id) is not None:
        return True
    open_leave = exists().where(HomeLeave.student_id == user.id, HomeLeave.closed_at.is_(None))
    if await session.scalar(select(open_leave)):
        return True
    used = exists().where(Outing.request_id == OutingRequest.id)
    return bool(
        await session.scalar(
            select(
                exists().where(
                    OutingRequest.student_id == user.id,
                    OutingRequest.day == rules.ist_date(datetime.now(UTC)),
                    or_(
                        OutingRequest.status == RequestStatus.PENDING,
                        and_(OutingRequest.status == RequestStatus.APPROVED, ~used),
                    ),
                )
            )
        )
    )


@dataclass(frozen=True)
class Returned:
    outing: Outing
    back: safe_return.Back | None  # the safe-return share it ended, if any
    alerts: list[int] = field(default_factory=list)  # followers told (send after the commit)


async def mark_return(
    session: AsyncSession,
    student_id: uuid.UUID,
    *,
    pepper: str,
    gate_id: uuid.UUID | None = None,
    commit: bool = True,
    at: datetime | None = None,
    via: InVia | None = None,
    web_url: str | None = None,
    refuse_leave: bool = False,
) -> Returned | None:
    """Atomic: two simultaneous 'I'm back' taps (or scans) close the outing once. Ends its
    safe-return share in the same transaction (`pepper`: the code pepper, which identifies
    the contact's viewer row).

    `at` and `via` are for the hostel office's corrections (app/services/corrections.py) and
    an unrecorded return; students and gates always get the database clock. `web_url`: a
    return happening now (the student's tap or scan): the people they share their location
    with are told they're back (services/followers.py), in the same transaction.

    Lock order: the safe-return share before the outing, as stopping a share and the sweep's
    expiry take them (share, then forget_address on the outing); the opposite order would
    deadlock with them.

    `refuse_leave`: the student's own "I'm back" raises OnLeave for a home-leave outing. It is
    read with the outing the update closes, so a leave started after an earlier check can't
    be ended here."""
    open_outing = (
        await session.execute(
            select(Outing.id, Outing.safe_return_session_id, Outing.home_leave_id).where(
                Outing.student_id == student_id, Outing.returned_at.is_(None)
            )
        )
    ).one_or_none()
    if open_outing is None:
        return None
    if refuse_leave and open_outing.home_leave_id is not None:  # set at start, never changed
        raise OnLeave
    if open_outing.safe_return_session_id is not None:  # set at check-out, never changed
        await session.execute(
            select(ShareSession.id)
            .where(ShareSession.id == open_outing.safe_return_session_id)
            .with_for_update()
        )
    returned = (
        await session.execute(
            update(Outing)
            # This outing only: if a parallel request closed it first, there's nothing to do.
            .where(Outing.id == open_outing.id, Outing.returned_at.is_(None))
            .values(
                returned_at=at if at is not None else func.now(),
                in_via=via or (InVia.GATE if gate_id else InVia.SELF),
                in_gate_id=gate_id,
            )
            .returning(Outing)
        )
    ).scalar_one_or_none()
    if returned is None:
        if commit:
            await session.commit()
        return None
    told: list[int] = []
    if web_url is not None and at is None and via is None:
        student = await session.get(User, student_id)
        if student is not None:  # before finish() forgets the safe-return contact's address
            told = await followers.back(
                session,
                student,
                returned,
                datetime.now(UTC),
                web_url,
                contact=returned.safe_return_email,
            )
    back = await safe_return.finish(session, returned, pepper)
    if returned.home_leave_id is not None:  # back from home leave: the leave is over too
        await home_leave.close_with_outing(session, returned.home_leave_id)
    if commit:
        await session.commit()
    return Returned(returned, back, told)


async def history(
    session: AsyncSession, student_id: uuid.UUID, *, limit: int, before: datetime | None
) -> OutingPage:
    query = select(Outing).where(Outing.student_id == student_id)
    if before is not None:
        query = query.where(Outing.left_at < before)
    rows = list(
        (await session.execute(query.order_by(Outing.left_at.desc()).limit(limit + 1))).scalars()
    )
    now = datetime.now(UTC)
    page = rows[:limit]
    leaves = await home_leave.briefs(session, page)
    return OutingPage(
        items=[to_out(o, now, leaves.get(o.id)) for o in page],
        next_before=page[-1].left_at if len(rows) > limit else None,
    )


async def summary(session: AsyncSession, student_id: uuid.UUID) -> OutingSummary:
    total, returned, late = (
        await session.execute(
            select(
                func.count(),
                func.count(Outing.returned_at),
                # An unrecorded return (closed at the next tap-out) isn't known to be late.
                func.count().filter(
                    Outing.returned_at > Outing.expected_return_at,
                    Outing.in_via.is_distinct_from(InVia.UNRECORDED),
                ),
            ).where(Outing.student_id == student_id)
        )
    ).one()
    open_outing = await current(session, student_id)
    currently = "in" if open_outing is None else status_of(open_outing, datetime.now(UTC))
    return OutingSummary(
        total=total,
        returned=returned,
        returned_late=late,
        on_time_rate=round((returned - late) / returned, 3) if returned else None,
        currently=currently,  # type: ignore[arg-type]
    )
