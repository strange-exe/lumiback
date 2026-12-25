"""Multi-day home leave (owner, 2026-12-01).

A student books 1 to 15 nights, starting at most 30 days ahead; the warden of their hostel
approves or declines it (head wardens and admins may decide any). Once started, a leave is an
ordinary open outing (outings.home_leave_id) due back on the end day, so the late alert,
escalation and return work as for any outing. One open leave per student, by the database.
campus_settings.leave_enabled stops new bookings only (api/home_leave.book_leave): a leave that
exists lives on whether it is on or off.

"Today" is the campus (IST) date. Booking, cancelling and deciding take `now` so tests can set
the clock. Nothing here commits: the routes audit, queue alerts and commit together.

A leave starts on one of its days (from the start day up to the day before the end day) by a
gate tap-out the student says is home leave (services/gates.py asks "home leave or short
trip?"), or by "I've left for home" in the app; the day's outing rules don't apply. It ends
only when its outing does (outings.mark_return: a gate tap-in or the hostel office). The
office may move an approved leave's end day (change_end), within the same 15 nights. The
sweep expires leaves that can no longer happen and sends the reminders (alerts.leave_sweep).
"""

import csv
import io
import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Literal

from sqlalchemy import ColumnElement, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.models import (
    Escalation,
    Gate,
    HomeLeave,
    Hostel,
    LeaveStatus,
    Outing,
    User,
    UserRole,
    Via,
    WardenHostel,
)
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


class AccountOff(Exception):
    """The student's account was deleted or turned off while the booking waited for it."""


class AlreadyOpen(Exception):
    """The student already has a leave waiting, booked or under way."""


class NotFound(Exception):
    pass


class NotOpen(Exception):
    """Decided, cancelled, expired or already started: nothing left to do with it."""


class DatesPassed(Exception):
    """An approval after the leave's start day: it could no longer start as booked."""


class Busy(Exception):
    """An open leave's row is held by someone else right now: a start, a decision, a cancel."""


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


def _nights_refusal(start_day: date, end_day: date) -> str | None:
    nights = (end_day - start_day).days
    if nights < 1:
        return "Home leave is at least 1 night: the return day must be after the start day."
    if nights > MAX_NIGHTS:
        return f"Home leave is at most {MAX_NIGHTS} nights."
    return None


def booking_refusal(start_day: date, end_day: date, now: datetime) -> str | None:
    """Why these dates can't be booked today (the IST date of `now`), or None."""
    today = rules.ist_date(now)
    if problem := _nights_refusal(start_day, end_day):
        return problem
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
        f"leave-end:{leave_id}:",
    ]


def reminder_keys(leave_id: uuid.UUID) -> list[str]:
    """The end-day and overdue reminders still queued: given up when the end day moves."""
    return [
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


async def _locked(session: AsyncSession, leave_id: uuid.UUID) -> HomeLeave | None:
    """The leave under a row lock, as the database has it once locked: an earlier read in this
    transaction (the gate's `startable`) must not leave stale values behind the lock."""
    return await session.get(HomeLeave, leave_id, with_for_update=True, populate_existing=True)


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
    leave = await _locked(session, leave_id)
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
    moment.

    Holds the student's row (FOR SHARE) and reads it afresh first: a hostel move or role change
    (which lock it to check for an open leave) waits for this booking, and one that committed
    after the request read the student is what the booking sees (audit run-21)."""
    locked = await session.get(
        User, student.id, with_for_update={"read": True}, populate_existing=True
    )
    if locked is None or not locked.active:
        # Deleted or turned off after the request signed in: turning an account off closes its
        # open leave, and a booking that waited on it must not leave a new one behind.
        raise AccountOff
    student = locked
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
    leave = await _locked(session, leave_id)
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


# The office's note on a leave closed because the account was turned off (it shows on the
# student's record and, once the account is back on, to the student).
ACCOUNT_OFF_NOTE = "Closed when the account was turned off."
NOTE_MAX = 200  # HomeLeave.note's length


async def lock_open(session: AsyncSession, student_id: uuid.UUID) -> list[HomeLeave]:
    """The student's open leaves under a row lock, as the database has them. Busy if one is
    held by someone else (a start, a decision, a cancel): never waited for, as a start then
    needs the student's row to save its outing, which the caller (turning the account off)
    holds, and the two would wait on each other."""
    open_ = (HomeLeave.student_id == student_id, HomeLeave.closed_at.is_(None))
    held = list(
        await session.scalars(
            select(HomeLeave)
            .where(*open_)
            .with_for_update(skip_locked=True)
            .execution_options(populate_existing=True)
        )
    )
    every = await session.scalar(select(func.count()).select_from(HomeLeave).where(*open_))
    if every != len(held):
        raise Busy
    return held


async def close_account_off(
    session: AsyncSession, leave: HomeLeave, by: uuid.UUID, now: datetime
) -> None:
    """The student's account was turned off (by `by`) before this leave started (waiting or
    booked; the caller holds it from `lock_open` and has checked they aren't out). It closes
    and stays on their record as declined by that staff member, the note saying why: the one
    final status that shows the office's note and who closed it wherever leaves are listed
    ("cancelled" reads as the student's own doing). A booked leave's approval stays in the
    audit log. Its alerts still queued are given up. The student isn't told: they're signed
    out, and nothing is sent to an account that is off."""
    leave.status = LeaveStatus.DECLINED
    leave.decided_by = by
    leave.decided_at = now
    leave.called_parent = False  # that was about the approval, if there was one
    leave.closed_at = now
    note = f"{ACCOUNT_OFF_NOTE} Earlier note: {leave.note}" if leave.note else ACCOUNT_OFF_NOTE
    leave.note = note[:NOTE_MAX]
    await outbox.cancel(session, alert_keys(leave.id))


async def has_open(session: AsyncSession, student_id: uuid.UUID) -> bool:
    """Whether the student has a leave waiting, booked or under way (a pure read)."""
    return bool(
        await session.scalar(
            select(
                select(HomeLeave.id)
                .where(HomeLeave.student_id == student_id, HomeLeave.closed_at.is_(None))
                .exists()
            )
        )
    )


async def any_for(session: AsyncSession, staff: Staff) -> bool:
    """Whether any leave of the staff member's hostels exists, open or closed (a pure read):
    the Leave page is the office's register of home leave, so it stays while there is one."""
    return bool(
        await session.scalar(
            select(select(HomeLeave.id).where(staff.covers(HomeLeave.hostel_id)).exists())
        )
    )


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


def _office_may_act(staff: Staff, leave: HomeLeave) -> bool:
    """A leave of the staff member's hostels, never their own (set_role refuses to make a
    student with leave open staff; this holds even if one slips through)."""
    return (
        leave.student_id is not None
        and leave.student_id != staff.user.id
        and staff.covers_hostel(leave.hostel_id)
    )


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
    """Approves or declines a waiting leave. Out of the staff member's hostels, or their own:
    NotFound, as if it didn't exist. The caller audits and commits."""
    leave = await _locked(session, leave_id)
    if leave is None or not _office_may_act(staff, leave):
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


# Put on a late escalation the office's end-day change settles (Escalation.note's length).
ESCALATION_SETTLED = "Leave end date changed by the office"
ESCALATION_NOTE_MAX = 200


@dataclass(frozen=True)
class EndChanged:
    leave: HomeLeave
    student: User
    was: date  # the end day before this change
    due: datetime  # the new return time
    settled: bool  # an open late escalation was resolved (the caller audits that too)


def end_refusal(leave: HomeLeave, end_day: date, away: bool, now: datetime) -> str | None:
    """Why the office can't move this leave's end day to `end_day`, or None: the same 1 to 15
    nights as a booking (spec Q4); once away, not to a day already gone; and before it has
    started, not to today or earlier (it starts only before its end day, so it could never
    start and the sweep would expire it). Its own end day again is no move, and isn't refused
    for that."""
    if problem := _nights_refusal(leave.start_day, end_day):
        return problem
    today = rules.ist_date(now)
    if away and end_day < today:
        return "The return day has already passed."
    if not away and end_day != leave.end_day and end_day <= today:
        return "This leave hasn't started. Pick a return day after today."
    return None


async def _outing_locked(session: AsyncSession, leave_id: uuid.UUID) -> Outing | None:
    return await session.scalar(
        select(Outing).where(Outing.home_leave_id == leave_id).with_for_update()
    )


async def _settle_escalation(
    session: AsyncSession, staff: Staff, outing_id: uuid.UUID, note: str | None, now: datetime
) -> bool:
    """An open late escalation for this outing is resolved: the office has spoken to them, and
    they are no longer late (change_end refuses a return time already gone). True if one was."""
    escalation = await session.scalar(
        select(Escalation)
        .where(Escalation.outing_id == outing_id, Escalation.resolved_at.is_(None))
        .with_for_update()
    )
    if escalation is None:
        return False
    escalation.resolved_at = now
    escalation.resolved_by = staff.user.id
    settled = f"{ESCALATION_SETTLED}: {note}" if note else ESCALATION_SETTLED
    escalation.note = settled[:ESCALATION_NOTE_MAX]
    return True


async def change_end(
    session: AsyncSession,
    staff: Staff,
    leave_id: uuid.UUID,
    end_day: date,
    note: str | None,
    now: datetime,
) -> EndChanged | None:
    """The hostel office moves an approved leave's end day (booked or away; extensions are by
    phone). Away: its outing's return time moves to the new day's (under a row lock, as
    running late does), the late alert runs again from it, an open late escalation is
    resolved, and the end-day and overdue reminders start again. The first end day is kept
    (original_end_day). None: it already ends that day (nothing changes). The caller audits,
    tells the student and commits.

    NotFound: not in the staff member's hostels, their own, or no such leave. NotOpen: not
    approved, or closed. Refused: the dates aren't allowed, or once away, the new return time
    has already passed (they would still be late, with the escalation closed for good)."""
    # The outing first, then the leave: the order outings.mark_return locks them in.
    outing = await _outing_locked(session, leave_id)
    leave = await _locked(session, leave_id)
    if leave is None or not _office_may_act(staff, leave):
        raise NotFound
    if leave.status is not LeaveStatus.APPROVED or leave.closed_at is not None:
        raise NotOpen
    if outing is None:
        outing = await _outing_locked(session, leave.id)  # started a moment ago
    if outing is not None and outing.returned_at is not None:
        raise NotOpen  # back (its return closes the leave in the same transaction)
    away = outing is not None
    if problem := end_refusal(leave, end_day, away, now):
        raise Refused(problem)
    if end_day == leave.end_day:
        return None
    student = await session.get(User, leave.student_id)
    assert student is not None  # the leave's student_id is set
    new_due = await due(session, student, end_day)
    settled = False
    if outing is not None:
        if new_due <= now:  # also covers a time before they left
            raise Refused("That return time has already passed.")
        outing.expected_return_at = new_due
        # The late alert runs again from the new time (its outbox key carries the due time).
        # A second escalation can't open (one per outing); the 9 AM reminders still run.
        outing.overdue_notified_at = None
        outing.late_reply = None
        outing.late_replied_at = None
        settled = await _settle_escalation(session, staff, outing.id, note, now)
        await outbox.cancel(session, reminder_keys(leave.id))
    was = leave.end_day
    if leave.original_end_day is None:
        leave.original_end_day = was
    leave.end_day = end_day
    leave.end_changed_by = staff.user.id
    leave.end_changed_at = now
    leave.due_reminded_at = None  # the new end day's morning reminder
    await session.flush()
    return EndChanged(leave, student, was, new_due, settled)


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


def _office_rows():
    return (
        select(HomeLeave, User, Outing)
        .outerjoin(User, User.id == HomeLeave.student_id)
        .outerjoin(Outing, Outing.home_leave_id == HomeLeave.id)
    )


def _in_scope(staff: Staff, hostel_id: uuid.UUID | None) -> list[ColumnElement[bool]]:
    """The office's leaves (by the hostel booked from), optionally one of its hostels (checked
    by the caller)."""
    where = [staff.covers(HomeLeave.hostel_id)]
    if hostel_id is not None:
        where.append(HomeLeave.hostel_id == hostel_id)
    return where


async def queue(
    session: AsyncSession, staff: Staff, view: View, hostel_id: uuid.UUID | None = None
) -> list[tuple[HomeLeave, User | None, Outing | None]]:
    """One view of the office's leaves (a warden: their hostels only; `hostel_id`: one of
    them), at most LISTED rows. waiting: oldest first; booked: by start day; away: the
    earliest due (overdue) first; past: closed, newest first."""
    where, order = _in_view(view)
    rows = await session.execute(
        _office_rows().where(*_in_scope(staff, hostel_id), where).order_by(*order).limit(LISTED)
    )
    return [tuple(r) for r in rows]


def _starting_in(days: tuple[date, date] | None) -> list[ColumnElement[bool]]:
    """Leaves whose start day is in [first, last] (a range puts a leave in by its start day)."""
    if days is None:
        return []
    return [HomeLeave.start_day >= days[0], HomeLeave.start_day <= days[1]]


async def past(
    session: AsyncSession,
    staff: Staff,
    *,
    hostel_id: uuid.UUID | None,
    days: tuple[date, date] | None,
    before: datetime | None,
    limit: int,
) -> tuple[list[tuple[HomeLeave, User | None, Outing | None]], datetime | None]:
    """The office's closed leaves (back, declined, cancelled, expired), newest closed first; an
    optional hostel and start-day range; `before` (a closed_at) pages back, never splitting
    leaves closed at the same instant (one sweep expires many at once). Returns the page and
    the next `before`, None on the last page."""
    from app.services.records import whole_ties  # records imports services that import this

    base = (
        _office_rows()
        .where(*_in_scope(staff, hostel_id), HomeLeave.closed_at.is_not(None), *_starting_in(days))
        .order_by(HomeLeave.closed_at.desc(), HomeLeave.id.desc())
    )
    if before is not None:
        base = base.where(HomeLeave.closed_at < before)
    rows = list(await session.execute(base.limit(limit + 1)))
    page, more = await whole_ties(
        session,
        base,
        rows,
        limit,
        at=lambda row: row[0].closed_at,
        col=HomeLeave.closed_at,
        id_col=HomeLeave.id,
        row_id=lambda row: row[0].id,
    )
    return [tuple(r) for r in page], (page[-1][0].closed_at if more else None)


# The leave register download's columns, in order (as the Register's download: plain words,
# every time on the campus clock).
REGISTER_COLUMNS = (
    "Student",
    "Roll number",
    "Hostel",
    "Email",
    "Destination",
    "Start day",
    "Return day",
    "Nights",
    "Return day first booked",
    "Status",
    "Decided by",
    "Decided (IST)",
    "Called parent",
    "Left (IST)",
    "Left through",
    "Due back (IST)",
    "Back (IST)",
    "Came back through",
    "Minutes late",
    "Corrected by office",
)
_CLOSED_WORDS = {
    LeaveStatus.DECLINED: "Declined",
    LeaveStatus.CANCELLED: "Cancelled by student",
    LeaveStatus.EXPIRED: "Expired",
}


def _register_status(leave: HomeLeave, outing: Outing | None, late: int, now: datetime) -> str:
    if outing is not None:
        if outing.returned_at is not None:
            return "Back late" if late > 0 else "Back on time"
        return "Late, not back" if outing.expected_return_at < now else "Away"
    if leave.status is LeaveStatus.PENDING:
        return "Waiting"
    return _CLOSED_WORDS.get(leave.status, "Booked")


async def register_csv(
    session: AsyncSession,
    staff: Staff,
    first: date,
    last: date,
    hostel_id: uuid.UUID | None = None,
) -> str:
    """Every leave of the office's hostels (optionally one, checked by the caller) starting in
    [first, last], any status, by start day then when booked: who, where, what was decided,
    and when and how the student left and came back. Typed cells are neutralised as in the
    Register's download (services/admin.outings_csv)."""
    from app.services import admin as office  # admin imports this module

    decider = aliased(User)
    out_gate, in_gate = aliased(Gate), aliased(Gate)
    rows = await session.execute(
        select(
            HomeLeave,
            User,
            Outing,
            Hostel.name,
            decider.name,
            out_gate.name,
            in_gate.name,
            office.CORRECTED,
            office.CANCELLED,
        )
        .outerjoin(User, User.id == HomeLeave.student_id)
        .outerjoin(Outing, Outing.home_leave_id == HomeLeave.id)
        .outerjoin(Hostel, Hostel.id == HomeLeave.hostel_id)  # the hostel booked from
        .outerjoin(decider, decider.id == HomeLeave.decided_by)
        .outerjoin(out_gate, out_gate.id == Outing.out_gate_id)
        .outerjoin(in_gate, in_gate.id == Outing.in_gate_id)
        .where(*_in_scope(staff, hostel_id), *_starting_in((first, last)))
        .order_by(HomeLeave.start_day, HomeLeave.created_at)
    )
    safe, ist = office._safe, office._ist
    buffer = io.StringIO()
    buffer.write(office.CSV_BOM)
    writer = csv.writer(buffer)
    writer.writerow(REGISTER_COLUMNS)
    now = datetime.now(UTC)
    for leave, u, o, hostel, decided_by, out_name, in_name, corrected, cancelled in rows:
        if u is not None:
            name = u.name
        else:  # a deleted account: only a leave its outing used is kept, with the name on it
            name = office.student_name(o, u) if o is not None else "(deleted account)"
        roll_no = u.roll_no if u is not None else (o.student_roll_no if o is not None else None)
        late = 0
        taken: list[str | int] = [""] * 7  # never started
        if o is not None:
            late = max(
                0, int(((o.returned_at or now) - o.expected_return_at).total_seconds() // 60)
            )
            # A cancel closed the record at the time it started: no return, no lateness.
            taken = [
                ist(o.left_at),
                safe(office._through(o.out_via, out_name)),
                ist(o.expected_return_at),
                "" if cancelled else ist(o.returned_at),
                "" if cancelled else safe(office._through(o.in_via, in_name)),
                "" if cancelled else late,
                "Yes" if corrected else "No",
            ]
        cancelled_tap = o is not None and cancelled
        status = office.CANCELLED_STATUS if cancelled_tap else _register_status(leave, o, late, now)
        writer.writerow(
            [
                safe(name),
                safe(roll_no or ""),
                safe(hostel or ""),
                safe(u.email if u is not None else ""),
                safe(leave.destination),
                leave.start_day.isoformat(),
                leave.end_day.isoformat(),
                nights_of(leave),
                leave.original_end_day.isoformat() if leave.original_end_day else "",
                status,
                safe(decided_by or ""),
                ist(leave.decided_at),
                "Yes" if leave.called_parent else "No",
                *taken,
            ]
        )
    return buffer.getvalue()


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
