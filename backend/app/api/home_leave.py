"""Multi-day home leave: the student's bookings (/leave) and the hostel office's decisions
(/admin/leave). Every route checks the caller first. Switching leave off (Settings) stops new
bookings only: every leave that exists lives on (read, cancel, start, decide, move, return).

The office sees only its own hostels' leaves (by the hostel the student booked from); another
hostel's leave is a 404, as if it didn't exist. It decides waiting leaves and moves an
approved leave's end day; a return is recorded as for any outing (an outing correction).
Reads are pure, so a developer's view as reads them; every change is refused there
(deps._view_as).
"""

import uuid
from datetime import UTC, date, datetime
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Response, status
from pydantic import AwareDatetime
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin import NO_STORE, day_range, own_hostel
from app.api.deps import (
    UNAUTHORIZED,
    CurrentUser,
    IdempotencyKey,
    LimiterDep,
    OutboxDep,
    PushDep,
    SessionDep,
    StaffUser,
    enforce,
    too_many,
)
from app.db import allow_long_queries
from app.models import Gate, HomeLeave, Hostel, LeaveStatus, Outing, User
from app.push import DAY, PushMessage
from app.schemas import (
    AdminLeaveOut,
    LeaveDecisionIn,
    LeaveEndIn,
    LeaveIn,
    LeaveListOut,
    LeaveOut,
    LeavePage,
    OutingOut,
)
from app.security.rate_limit import Limit, RateLimited
from app.services import alerts, gates, idempotency, outings, staff
from app.services import home_leave as svc
from app.services.admin import MAX_EXPORT_DAYS, person_label, register_row, student_name
from app.services.audit_trail import AUDIT_TARGET_MAX, audit

router = APIRouter(prefix="/leave", tags=["home leave"])
office = APIRouter(prefix="/admin/leave", tags=["home leave"])

# Each booking pushes the hostel's wardens: a few an hour is plenty (one open leave at a time).
LEAVE_ASKS = Limit(max_hits=10, window_seconds=3600)
# "I've left for home": one start per leave, so a few tries an hour is plenty.
LEAVE_STARTS = Limit(max_hits=10, window_seconds=3600)
# Every end-day move messages the student (push, or email without the app), each its own
# message: a few an hour per leave, whoever moves it, so back and forth can't flood them.
LEAVE_END_MOVES = Limit(max_hits=5, window_seconds=3600)
LEAVE_ROUTE = "leave:book"  # services/idempotency.py
CALLED_PARENT = ", called parent"  # added to a decision's audit target

NOT_FOUND = HTTPException(status.HTTP_404_NOT_FOUND, detail="No such leave")
STUDENTS_ONLY = HTTPException(status.HTTP_403_FORBIDDEN, detail="Students only")
ALREADY_OPEN = HTTPException(
    status.HTTP_409_CONFLICT,
    detail="You already have home leave booked or waiting. Cancel it first to book another.",
)
LEAVE_OFF = HTTPException(status.HTTP_409_CONFLICT, detail="Home leave is switched off right now.")


async def _student_only(session: AsyncSession, me: User) -> None:
    """Staff can't book or cancel leave (nor approve their own through staff powers)."""
    if await staff.staff_of(session, me) is not None:
        raise STUDENTS_ONLY


def _leave_out(leave: HomeLeave, outing: Outing | None, now: datetime) -> LeaveOut:
    return LeaveOut(
        id=leave.id,
        start_day=leave.start_day,
        end_day=leave.end_day,
        nights=svc.nights_of(leave),
        destination=leave.destination,
        reason=leave.reason,
        status=leave.status.value,
        phase=svc.phase_of(leave, outing, now),
        note=leave.note,
        decided_at=leave.decided_at,
        created_at=leave.created_at,
        original_end_day=leave.original_end_day,
    )


async def _replayed(session: AsyncSession, first: dict, student_id: uuid.UUID) -> LeaveOut:
    """The answer to a retried booking, read from the leave as it is now. Only its id is kept
    with the key: never what the student wrote (services/idempotency.py, the privacy page)."""
    found = (
        await session.execute(
            select(HomeLeave, Outing)
            .outerjoin(Outing, Outing.home_leave_id == HomeLeave.id)
            .where(HomeLeave.id == uuid.UUID(first["id"]), HomeLeave.student_id == student_id)
        )
    ).first()
    if found is None:  # gone since (kept a day, leaves far longer): as for any unknown leave
        raise NOT_FOUND
    return _leave_out(found[0], found[1], datetime.now(UTC))


# ---------- the student ----------


@router.get("")
async def my_leave(me: CurrentUser, session: SessionDep) -> LeaveListOut:
    """The open leave (waiting, booked or under way) and the last few closed ones. Staff have
    none (a developer viewing as a student sees their own, empty)."""
    now = datetime.now(UTC)
    open_, past = await svc.mine(session, me.id)
    return LeaveListOut(
        open=_leave_out(*open_, now) if open_ else None,
        past=[_leave_out(leave, outing, now) for leave, outing in past],
    )


@router.post("", status_code=status.HTTP_201_CREATED)
async def book_leave(
    body: LeaveIn,
    me: CurrentUser,
    session: SessionDep,
    push: PushDep,
    limiter: LimiterDep,
    key: IdempotencyKey = None,
) -> LeaveOut:
    """Books home leave for the hostel's office to decide, and tells its wardens. A retry with
    the same Idempotency-Key gets that leave as it is now, with no second booking or push,
    even once leave is switched off; a new booking then is refused (LEAVE_OFF)."""
    await _student_only(session, me)
    student_id, name = me.id, me.name  # readable after a rollback
    digest = idempotency.fingerprint(body)
    if (
        first := await idempotency.replay(session, student_id, LEAVE_ROUTE, key, digest)
    ) is not None:
        return await _replayed(session, first, student_id)
    if not await gates.leave_enabled(session):
        raise LEAVE_OFF
    await enforce(limiter, "leave:user", str(student_id), LEAVE_ASKS)
    now = datetime.now(UTC)
    try:
        leave = await svc.book(session, me, body, now)
    except svc.Refused as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail=e.message) from None
    except svc.AccountOff:
        raise UNAUTHORIZED from None  # as sign-in answers a turned-off account: the app signs out
    except svc.AlreadyOpen:
        # A copy of this request (same key) that got there first: its answer, not a 409.
        first = await idempotency.replay(session, student_id, LEAVE_ROUTE, key, digest)
        if first is not None:
            return await _replayed(session, first, student_id)
        raise ALREADY_OPEN from None
    hostel_id = leave.hostel_id  # as booked, under the lock (a move may have just committed)
    out = _leave_out(leave, None, now)
    idempotency.remember(session, student_id, LEAVE_ROUTE, key, digest, {"id": str(out.id)})
    if (
        first := await idempotency.commit(session, student_id, LEAVE_ROUTE, key, digest)
    ) is not None:
        return await _replayed(session, first, student_id)
    asked = (
        f"{svc.day_text(out.start_day)} to {svc.day_text(out.end_day)} "
        f"({svc.nights_text(out.nights)})"
    )
    for person in await staff.office_for(session, hostel_id):
        push.to_user(
            person.id,
            PushMessage(
                title="Home leave request",
                body=f"{name} asked to go home {asked}.",
                url="/office/leave",
                channel=alerts.REQUESTS,
                tag=f"leave:{out.id}",  # later news of this leave replaces it
                ttl=DAY,
            ),
        )
    return out


@router.delete("/{leave_id}", status_code=status.HTTP_204_NO_CONTENT)
async def cancel_leave(leave_id: uuid.UUID, me: CurrentUser, session: SessionDep) -> None:
    """Calls off a leave that hasn't started (waiting or booked)."""
    await _student_only(session, me)
    try:
        await svc.cancel(session, me.id, leave_id, datetime.now(UTC))
    except svc.NotFound:
        raise NOT_FOUND from None
    except svc.NotOpen:
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="This leave has already started or closed."
        ) from None
    await session.commit()


@router.post("/{leave_id}/start", status_code=status.HTTP_201_CREATED)
async def start_leave(
    leave_id: uuid.UUID, me: CurrentUser, session: SessionDep, limiter: LimiterDep
) -> OutingOut:
    """ "I've left for home": starts an approved leave on one of its days without a gate scan
    (an ordinary outing due back on the end day). Never starts safe return."""
    await _student_only(session, me)
    await enforce(limiter, "leave-start:user", str(me.id), LEAVE_STARTS)
    now = datetime.now(UTC)
    try:
        outing = await svc.start(session, me, leave_id, now)
    except svc.NotFound:
        raise NOT_FOUND from None
    except svc.NotStartable as e:
        raise HTTPException(status.HTTP_409_CONFLICT, detail=e.message) from None
    except outings.AlreadyOut:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail="You're on an outing. Scan in at the gate first, then start your leave.",
        ) from None
    await session.commit()
    await session.refresh(outing)
    return await outings.out_with_leave(session, outing, now)


# ---------- the hostel office ----------


async def leave_hostel(
    session: AsyncSession, staff_: staff.Staff, hostel_id: uuid.UUID | None
) -> uuid.UUID | None:
    """A leave view's hostel filter: one of the office's hostels (own_hostel), and for staff of
    every hostel one that exists. Either way another or unknown id is 404 "Not found"."""
    hostel_id = own_hostel(staff_, hostel_id)
    if hostel_id is not None and await session.get(Hostel, hostel_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Not found")
    return hostel_id


async def leave_rows(
    session: AsyncSession, rows: list[tuple[HomeLeave, User | None, Outing | None]], now: datetime
) -> list[AdminLeaveOut]:
    """Rows for the office (the Leave page and a student's record, api/records.py), with
    hostel, gate and decider names read once for the page. A started leave carries its outing
    as a Register row."""
    hostel_ids = {leave.hostel_id for leave, _, _ in rows if leave.hostel_id}
    hostel_ids |= {o.hostel_id for _, _, o in rows if o is not None and o.hostel_id}
    gate_ids = {o.out_gate_id for _, _, o in rows if o is not None and o.out_gate_id}
    gates_ = (
        dict((await session.execute(select(Gate.id, Gate.name).where(Gate.id.in_(gate_ids)))).all())
        if gate_ids
        else {}
    )
    hostels = (
        dict(
            (
                await session.execute(
                    select(Hostel.id, Hostel.name).where(Hostel.id.in_(hostel_ids))
                )
            ).all()
        )
        if hostel_ids
        else {}
    )
    decider_ids = {leave.decided_by for leave, _, _ in rows if leave.decided_by}
    deciders = (
        dict(
            (
                await session.execute(select(User.id, User.name).where(User.id.in_(decider_ids)))
            ).all()
        )
        if decider_ids
        else {}
    )
    staffed = await svc.hostels_with_wardens(
        session,
        {
            leave.hostel_id
            for leave, _, _ in rows
            if leave.hostel_id and leave.status is LeaveStatus.PENDING
        },
    )
    out = []
    for leave, u, o in rows:
        if u is not None:
            name = u.name
        else:  # a deleted account: only a leave its outing used is kept, with the name on it
            name = student_name(o, u) if o is not None else "(deleted account)"
        # The family contact is for calling about an open leave (the student can't change
        # hostel or role while one is open). A closed one leaves it out: the office it was
        # booked from may no longer look after them.
        contact = u if u is not None and leave.closed_at is None else None
        out.append(
            AdminLeaveOut(
                id=leave.id,
                student_id=leave.student_id,
                name=name,
                email=u.email if u else None,
                roll_no=u.roll_no if u else (o.student_roll_no if o else None),
                hostel=hostels.get(leave.hostel_id) if leave.hostel_id else None,
                start_day=leave.start_day,
                end_day=leave.end_day,
                nights=svc.nights_of(leave),
                destination=leave.destination,
                reason=leave.reason,
                parent_knows_at=leave.parent_knows_at,
                status=leave.status.value,
                phase=svc.phase_of(leave, o, now),
                called_parent=leave.called_parent,
                decided_by=deciders.get(leave.decided_by) if leave.decided_by else None,
                decided_at=leave.decided_at,
                note=leave.note,
                created_at=leave.created_at,
                outing_id=o.id if o else None,
                expected_return_at=o.expected_return_at if o else None,
                emergency_name=contact.emergency_name if contact else None,
                emergency_relation=contact.emergency_relation if contact else None,
                emergency_phone=contact.emergency_phone if contact else None,
                original_end_day=leave.original_end_day,
                waiting_on=svc.waiting_on(leave, staffed),
                outing=register_row(
                    o,
                    u,
                    gates_.get(o.out_gate_id) if o.out_gate_id else None,
                    hostels.get(o.hostel_id) if o.hostel_id else None,
                    now,
                    leave,
                )
                if o is not None
                else None,
            )
        )
    return out


@office.get("")
async def list_leave(
    staff_: StaffUser,
    session: SessionDep,
    view: svc.View = "waiting",
    hostel_id: uuid.UUID | None = None,
) -> list[AdminLeaveOut]:
    """One view of the office's leaves: waiting (oldest first), booked, away (overdue first)
    or past (newest first; older phone builds: new clients page GET /past). `hostel_id`: one
    of the office's hostels (the one booked from)."""
    rows = await svc.queue(session, staff_, view, await leave_hostel(session, staff_, hostel_id))
    return await leave_rows(session, rows, datetime.now(UTC))


@office.get("/past")
async def past_leave(
    staff_: StaffUser,
    session: SessionDep,
    start: Annotated[date | None, Query(alias="from")] = None,
    end: Annotated[date | None, Query(alias="to")] = None,
    hostel_id: uuid.UUID | None = None,
    before: AwareDatetime | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> LeavePage:
    """The leave register: closed leaves (back, declined, cancelled, expired), newest closed
    first, a page at a time. `from`/`to`: leaves starting in that range (either, both or
    neither); `before`: the previous page's `next_before`."""
    days = day_range(start, end)
    rows, next_before = await svc.past(
        session,
        staff_,
        hostel_id=await leave_hostel(session, staff_, hostel_id),
        days=days,
        before=before,
        limit=limit,
    )
    return LeavePage(
        items=await leave_rows(session, rows, datetime.now(UTC)), next_before=next_before
    )


@office.get("/register.csv")
async def leave_register_csv(
    staff_: StaffUser,
    session: SessionDep,
    start: Annotated[date, Query(alias="from")],
    end: Annotated[date, Query(alias="to")],
    hostel_id: uuid.UUID | None = None,
) -> Response:
    """The leave register as a spreadsheet: every leave starting in [from, to] (IST dates, at
    most MAX_EXPORT_DAYS), any status, as the Register's download (GET /admin/outings.csv)."""
    hostel_id = await leave_hostel(session, staff_, hostel_id)
    if end < start or (end - start).days >= MAX_EXPORT_DAYS:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Choose a range of at most {MAX_EXPORT_DAYS} days",
        )
    if start.year < 2000 or end.year > 2999:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Choose real dates")
    await allow_long_queries(session)
    body = await svc.register_csv(session, staff_, start, end, hostel_id)
    return Response(
        content=body,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="home-leave-{start}-to-{end}.csv"',
            **NO_STORE,
        },
    )


@office.post("/{leave_id}/decision")
async def decide_leave(
    leave_id: uuid.UUID,
    body: LeaveDecisionIn,
    staff_: StaffUser,
    session: SessionDep,
    sender: OutboxDep,
) -> AdminLeaveOut:
    """Approves or declines a waiting leave; audited, and the student is told (push, or email
    without the app) once it commits."""
    now = datetime.now(UTC)
    try:
        leave = await svc.decide(
            session,
            staff_,
            leave_id,
            approve=body.approve,
            note=body.note,
            called_parent=body.called_parent,
            now=now,
        )
    except svc.NotFound:
        raise NOT_FOUND from None
    except svc.NotOpen:
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="This leave was already decided or cancelled."
        ) from None
    except svc.DatesPassed:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="Leave dates have passed") from None
    student = await session.get(User, leave.student_id)
    assert student is not None  # decide() refuses a deleted account's leave
    called = CALLED_PARENT if body.called_parent else ""
    target = person_label(
        student.email, student.name, student.roll_no, AUDIT_TARGET_MAX - len(called)
    )
    audit(
        session, staff_.user, f"leave:{'approve' if body.approve else 'decline'}", target + called
    )
    ids = await alerts.leave_decided(session, leave, student, sender.web_url)
    await session.commit()
    sender.send_now(ids)
    return (await leave_rows(session, [await svc.one(session, leave.id)], now))[0]


@office.post("/{leave_id}/end-day")
async def change_leave_end(
    leave_id: uuid.UUID,
    body: LeaveEndIn,
    staff_: StaffUser,
    session: SessionDep,
    sender: OutboxDep,
    limiter: LimiterDep,
) -> AdminLeaveOut:
    """Moves an approved leave's end day (booked or away): once away, its return time moves
    and the late alert runs from the new time. Audited, and the student is told. The same
    end day again changes nothing. Only saved moves count against LEAVE_END_MOVES: the hit is
    taken before any row is locked (never waiting on the limiter while holding the outing) and
    given back when nothing is saved (refused, a no-op after all, or a failed commit).

    Whether it is a move is only known under the row lock: the end day read here can be stale
    (another move may commit before the lock). So every request on an existing leave takes a
    hit. At the limit, a request that reads as the same day again may still run, but only as a
    no-op: if the locked row shows a move after all, it is refused (audit run-25 NV)."""
    now = datetime.now(UTC)
    hits: list[int] = []
    limited: RateLimited | None = None
    current = await session.scalar(select(HomeLeave.end_day).where(HomeLeave.id == leave_id))
    if current is not None:  # unknown ids are refused below
        try:
            hits = await limiter.hit_all([("leave-end:leave", str(leave_id), LEAVE_END_MOVES)])
        except RateLimited as e:
            if current != body.end_day:
                raise too_many(e) from None
            limited = e  # reads as a no-op: allowed only if it really is one
    saved = False
    try:
        changed = await _change_end(session, staff_, leave_id, body, now)
        if changed is not None and limited is not None:
            await session.rollback()
            raise too_many(limited) from None
        if changed is not None:
            ids = await _record_end_change(session, staff_, changed, sender.web_url)
            await session.commit()
            saved = True
            sender.send_now(ids)
    finally:
        if not saved:
            await limiter.undo(hits)
    return (await leave_rows(session, [await svc.one(session, leave_id)], now))[0]


async def _change_end(
    session: AsyncSession, staff_: staff.Staff, leave_id: uuid.UUID, body: LeaveEndIn, now: datetime
) -> svc.EndChanged | None:
    try:
        return await svc.change_end(session, staff_, leave_id, body.end_day, body.note, now)
    except svc.NotFound:
        raise NOT_FOUND from None
    except svc.NotOpen:
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="This leave isn't approved, or it has ended."
        ) from None
    except svc.Refused as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail=e.message) from None


async def _record_end_change(
    session: AsyncSession, staff_: staff.Staff, changed: svc.EndChanged, web_url: str
) -> list[int]:
    """Audits a saved end-day move and queues the student's message (sent after the commit)."""
    student = changed.student
    moved = f": {changed.was.isoformat()} -> {changed.leave.end_day.isoformat()}"
    target = person_label(
        student.email, student.name, student.roll_no, AUDIT_TARGET_MAX - len(moved)
    )
    audit(session, staff_.user, "leave:end-day", target + moved)
    if changed.settled:  # in the log like any other resolved escalation
        label = person_label(student.email, student.name, student.roll_no, AUDIT_TARGET_MAX)
        audit(session, staff_.user, "escalation:resolve", label)
    return await alerts.leave_end_changed(session, changed.leave, student, changed.due, web_url)
