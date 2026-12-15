"""Multi-day home leave (owner, 2026-12-01).

A student books 1 to 15 nights, starting at most 30 days ahead; the warden of their hostel
approves or declines it (head wardens and admins may decide any). Once started, a leave is an
ordinary open outing (outings.home_leave_id) due back on the end day, so the late alert,
escalation and return work as for any outing. One open leave per student, by the database.
Everything here is behind campus_settings.leave_enabled (api/deps.LeaveOn).

"Today" is the campus (IST) date. Booking, cancelling and deciding take `now` so tests can set
the clock. Nothing here commits: the routes audit, queue alerts and commit together.

A leave starts on one of its days (from the start day up to the day before the end day) by a
gate tap-out the student says is home leave (services/gates.py asks "home leave or short
trip?"), or by "I've left for home" in the app; the day's outing rules don't apply. It ends
only when its outing does (outings.mark_return: a gate tap-in or the hostel office).
"""

import uuid
from datetime import date, datetime, time, timedelta
from typing import Literal

from sqlalchemy import ColumnElement, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import HomeLeave, LeaveStatus, Outing, User, UserRole, Via, WardenHostel
from app.schemas import LeaveBrief, LeaveIn
from app.services import outbox, outings, rules
from app.services.staff import Staff

MAX_NIGHTS = 15
MAX_AHEAD_DAYS = 30
# The return time on the end day when the hostel has no rules set up (spec Q1's default).
FALLBACK_RETURN = time(20, 0)
OPEN_STATUSES = (LeaveStatus.PENDING, LeaveStatus.APPROVED)
PAST_SHOWN = 10  # closed leaves on the student's own list
ONE_OPEN = "uq_home_leaves_one_open_per_student"  # the index a second open leave breaks
LISTED = 100  # rows in one office view

View = Literal["waiting", "booked", "away", "past"]

NO_HOSTEL = "Choose your hostel in Account first."
NO_CONTACT = "Add your emergency contact in Account first."


class Refused(Exception):
    """A booking the limits don't allow; `message` is written for the student (a 422)."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


class AlreadyOpen(Exception):
    """The student already has a leave waiting, booked or under way."""


class NotFound(Exception):
    pass


class NotOpen(Exception):
    """Decided, cancelled, expired or already started: nothing left to do with it."""


class DatesPassed(Exception):
    """An approval after the leave's start day: it could no longer start as booked."""


class NotStartable(Exception):
    """Not approved, already started or closed, or today isn't one of its days; `message` is
    written for the student (a 409)."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


def day_text(day: date) -> str:
    """'Fri 19 Dec' (portable: no platform strftime flags)."""
    return f"{day:%a} {day.day} {day:%b}"


def dates_text(leave: HomeLeave) -> str:
    return f"{day_text(leave.start_day)} to {day_text(leave.end_day)}"


def nights_text(nights: int) -> str:
    return "1 night" if nights == 1 else f"{nights} nights"


def nights_of(leave: HomeLeave) -> int:
    return (leave.end_day - leave.start_day).days


def booking_refusal(start_day: date, end_day: date, now: datetime) -> str | None:
    """Why these dates can't be booked today (the IST date of `now`), or None."""
    today = rules.ist_date(now)
    nights = (end_day - start_day).days
    if nights < 1:
        return "Home leave is at least 1 night: the return day must be after the start day."
    if nights > MAX_NIGHTS:
        return f"Home leave is at most {MAX_NIGHTS} nights."
    if start_day < today:
        return "The start day has already passed."
    if start_day > today + timedelta(days=MAX_AHEAD_DAYS):
        return f"Book home leave at most {MAX_AHEAD_DAYS} days ahead."
    return None


async def due(session: AsyncSession, student: User, day: date) -> datetime:
    """When a leave ending on `day` is due back: the hostel's return-by time that day, or 8 PM
    if its rules aren't set up."""
    try:
        return (await rules.window_for(session, student, day)).return_by
    except rules.Refused:
        return rules.at(day, FALLBACK_RETURN)


def due_text(moment: datetime) -> str:
    """'9:30 PM, Sun 21 Dec' on the campus clock."""
    return f"{rules.clock(moment)}, {day_text(rules.ist_date(moment))}"


def phase_of(leave: HomeLeave, outing: Outing | None, now: datetime) -> str | None:
    """Booked (approved, not started), away, overdue or back; None unless approved."""
    if leave.status is not LeaveStatus.APPROVED:
        return None
    if outing is None:
        return "booked"
    if outing.returned_at is not None:
        return "back"
    return "overdue" if now > outing.expected_return_at else "away"


def alert_keys(leave_id: uuid.UUID) -> list[str]:
    """Outbox key prefixes of every alert about this leave still worth sending only while it
    is open (outbox.cancel matches by prefix)."""
    return [
        f"leave-decision:{leave_id}",
        f"leave-remind:{leave_id}",
        f"leave-backup:{leave_id}",
        f"leave-due:{leave_id}",
        f"leave-overdue:{leave_id}:",
        f"leave-overdue-office:{leave_id}:",
    ]


async def started(session: AsyncSession, leave_id: uuid.UUID) -> bool:
    """An outing was opened for this leave (it started, whether or not it has ended)."""
    return bool(
        await session.scalar(
            select(select(Outing.id).where(Outing.home_leave_id == leave_id).exists())
        )
    )


def brief(leave: HomeLeave) -> LeaveBrief:
    return LeaveBrief(id=leave.id, start_day=leave.start_day, end_day=leave.end_day)


async def briefs(session: AsyncSession, outing_list: list[Outing]) -> dict[uuid.UUID, LeaveBrief]:
    """The leaves these outings are, by outing id (outings that aren't a leave are left out)."""
    ids = {o.home_leave_id for o in outing_list if o.home_leave_id is not None}
    if not ids:
        return {}
    found = {
        leave.id: brief(leave)
        for leave in await session.scalars(select(HomeLeave).where(HomeLeave.id.in_(ids)))
    }
    return {
        o.id: found[o.home_leave_id]
        for o in outing_list
        if o.home_leave_id is not None and o.home_leave_id in found
    }


# ---------- starting and ending ----------


def _in_window(leave: HomeLeave, today: date) -> bool:
    """A leave starts on one of its days: from the start day up to the day before it ends."""
    return leave.start_day <= today < leave.end_day


async def startable(session: AsyncSession, student: User, now: datetime) -> HomeLeave | None:
    """The student's approved leave that could start now: not started, and today is one of
    its days. A pure read (the gate asks about it before anything is written)."""
    today = rules.ist_date(now)
    return await session.scalar(
        select(HomeLeave).where(
            HomeLeave.student_id == student.id,
            HomeLeave.status == LeaveStatus.APPROVED,
            HomeLeave.closed_at.is_(None),
            HomeLeave.start_day <= today,
            HomeLeave.end_day > today,
            ~select(Outing.id).where(Outing.home_leave_id == HomeLeave.id).exists(),
        )
    )


async def start(
    session: AsyncSession,
    student: User,
    leave_id: uuid.UUID,
    now: datetime,
    *,
    gate_id: uuid.UUID | None = None,
) -> Outing:
    """Starts the student's approved leave: an open outing due back on its end day (flushed,
    not committed). `gate_id`: tapped out at that gate (otherwise "I've left for home" in the
    app). The day's outing rules and forms don't apply, and safe return never starts.

    NotFound: not theirs. NotStartable: not approved, closed, started, or not one of its days.
    outings.AlreadyOut (after a rollback): they're already out, or a simultaneous start won."""
    leave = await session.get(HomeLeave, leave_id, with_for_update=True)
    if leave is None or leave.student_id != student.id:
        raise NotFound
    if leave.status is not LeaveStatus.APPROVED or leave.closed_at is not None:
        raise NotStartable("This leave isn't approved, or it has closed.")
    if await started(session, leave.id):
        raise NotStartable("This leave has already started.")
    today = rules.ist_date(now)
    if today < leave.start_day:
        raise NotStartable(f"This leave starts on {day_text(leave.start_day)}.")
    if not _in_window(leave, today):
        raise NotStartable("This leave's days have passed.")
    outing = Outing(
        student_id=student.id,
        home_leave_id=leave.id,
        destination=leave.destination,
        purpose="Home leave",
        expected_return_at=await due(session, student, leave.end_day),
        out_via=Via.GATE if gate_id else Via.SELF,
        out_gate_id=gate_id,
        hostel_id=leave.hostel_id,  # the office that approved it follows it
    )
    session.add(outing)
    try:
        await session.flush()
    except IntegrityError:
        await session.rollback()
        raise outings.AlreadyOut from None
    await session.refresh(outing)  # load left_at set by the database
    return outing


async def close_with_outing(session: AsyncSession, leave_id: uuid.UUID) -> None:
    """The leave's outing ended (outings.mark_return, in its transaction): the leave is over,
    and its alerts still queued are given up."""
    await session.execute(
        update(HomeLeave)
        .where(HomeLeave.id == leave_id, HomeLeave.closed_at.is_(None))
        .values(closed_at=func.now())
    )
    await outbox.cancel(session, alert_keys(leave_id))


# ---------- the student ----------


async def book(session: AsyncSession, student: User, body: LeaveIn, now: datetime) -> HomeLeave:
    """A pending leave for the student's hostel's office to decide (flushed, not committed).
    AlreadyOpen (after a rollback) when they have one open, even from a request at the same
    moment."""
    if student.hostel_id is None:
        raise Refused(NO_HOSTEL)
    if not student.emergency_phone:
        raise Refused(NO_CONTACT)
    if problem := booking_refusal(body.start_day, body.end_day, now):
        raise Refused(problem)
    leave = HomeLeave(
        student_id=student.id,
        hostel_id=student.hostel_id,
        start_day=body.start_day,
        end_day=body.end_day,
        destination=body.destination,
        reason=body.reason,
        parent_knows_at=now,
    )
    session.add(leave)
    try:
        await session.flush()
    except IntegrityError as e:
        await session.rollback()
        if getattr(getattr(e.orig, "diag", None), "constraint_name", None) != ONE_OPEN:
            raise
        raise AlreadyOpen from None
    await session.refresh(leave)
    return leave


async def cancel(
    session: AsyncSession, student_id: uuid.UUID, leave_id: uuid.UUID, now: datetime
) -> HomeLeave:
    """The student calls off a leave that hasn't started: waiting or booked."""
    leave = await session.get(HomeLeave, leave_id, with_for_update=True)
    if leave is None or leave.student_id != student_id:
        raise NotFound
    if (
        leave.closed_at is not None
        or leave.status not in OPEN_STATUSES
        or await started(session, leave.id)
    ):
        raise NotOpen
    leave.status = LeaveStatus.CANCELLED
    leave.closed_at = now
    await outbox.cancel(session, alert_keys(leave.id))
    return leave


async def mine(
    session: AsyncSession, student_id: uuid.UUID
) -> tuple[tuple[HomeLeave, Outing | None] | None, list[tuple[HomeLeave, Outing | None]]]:
    """The student's open leave (with its outing once started), and the last closed ones."""
    query = (
        select(HomeLeave, Outing)
        .outerjoin(Outing, Outing.home_leave_id == HomeLeave.id)
        .where(HomeLeave.student_id == student_id)
    )
    open_ = (await session.execute(query.where(HomeLeave.closed_at.is_(None)))).first()
    past = (
        await session.execute(
            query.where(HomeLeave.closed_at.is_not(None))
            .order_by(HomeLeave.created_at.desc())
            .limit(PAST_SHOWN)
        )
    ).all()
    return (tuple(open_) if open_ else None), [tuple(r) for r in past]


# ---------- the hostel office ----------


async def decide(
    session: AsyncSession,
    staff: Staff,
    leave_id: uuid.UUID,
    *,
    approve: bool,
    note: str | None,
    called_parent: bool,
    now: datetime,
) -> HomeLeave:
    """Approves or declines a waiting leave. Out of the staff member's hostels: NotFound, as if
    it didn't exist. The caller audits and commits."""
    leave = await session.get(HomeLeave, leave_id, with_for_update=True)
    if leave is None or leave.student_id is None or not staff.covers_hostel(leave.hostel_id):
        raise NotFound
    if leave.status is not LeaveStatus.PENDING:
        raise NotOpen
    if approve and leave.start_day < rules.ist_date(now):
        raise DatesPassed  # the sweep expires it (as it does every unanswered past start)
    leave.status = LeaveStatus.APPROVED if approve else LeaveStatus.DECLINED
    leave.decided_by = staff.user.id
    leave.decided_at = now
    leave.note = note
    leave.called_parent = called_parent
    if not approve:
        leave.closed_at = now
    return leave


def _in_view(view: View) -> tuple[ColumnElement[bool], tuple]:
    """A view's rows (on HomeLeave outer-joined to its Outing) and their order."""
    if view == "waiting":
        return HomeLeave.status == LeaveStatus.PENDING, (HomeLeave.created_at,)
    if view == "booked":
        return (
            (HomeLeave.status == LeaveStatus.APPROVED)
            & HomeLeave.closed_at.is_(None)
            & Outing.id.is_(None),
            (HomeLeave.start_day, HomeLeave.created_at),
        )
    if view == "away":  # the earliest due first: the overdue ones lead
        return Outing.id.is_not(None) & Outing.returned_at.is_(None), (Outing.expected_return_at,)
    return HomeLeave.closed_at.is_not(None), (HomeLeave.closed_at.desc(),)


async def queue(
    session: AsyncSession, staff: Staff, view: View
) -> list[tuple[HomeLeave, User | None, Outing | None]]:
    """One view of the office's leaves (a warden: their hostels only), at most LISTED rows.
    waiting: oldest first; booked: by start day; away: the earliest due (overdue) first;
    past: closed, newest first."""
    where, order = _in_view(view)
    rows = await session.execute(
        select(HomeLeave, User, Outing)
        .outerjoin(User, User.id == HomeLeave.student_id)
        .outerjoin(Outing, Outing.home_leave_id == HomeLeave.id)
        .where(staff.covers(HomeLeave.hostel_id), where)
        .order_by(*order)
        .limit(LISTED)
    )
    return [tuple(r) for r in rows]


async def one(
    session: AsyncSession, leave_id: uuid.UUID
) -> tuple[HomeLeave, User | None, Outing | None]:
    row = (
        await session.execute(
            select(HomeLeave, User, Outing)
            .outerjoin(User, User.id == HomeLeave.student_id)
            .outerjoin(Outing, Outing.home_leave_id == HomeLeave.id)
            .where(HomeLeave.id == leave_id)
        )
    ).one()
    return tuple(row)


async def hostels_with_wardens(session: AsyncSession, hostel_ids: set[uuid.UUID]) -> set[uuid.UUID]:
    """Of these hostels, the ones with a warden who gets the office's alerts (as
    staff.hostel_wardens): the others' leaves go straight to the head wardens."""
    if not hostel_ids:
        return set()
    return set(
        await session.scalars(
            select(WardenHostel.hostel_id)
            .join(User, User.id == WardenHostel.user_id)
            .where(
                WardenHostel.hostel_id.in_(hostel_ids),
                User.role == UserRole.WARDEN,
                User.email_verified_at.is_not(None),
                User.deactivated_at.is_(None),
            )
        )
    )


def waiting_on(leave: HomeLeave, staffed: set[uuid.UUID]) -> str | None:
    if leave.status is not LeaveStatus.PENDING:
        return None
    if leave.hostel_id in staffed and leave.backup_notified_at is None:
        return "warden"
    return "head_office"
