"""Gate tap-in / tap-out.

A scan proves two things before it changes anything:
1. the code is a current rotating code for an active gate (see app/security/gate_codes.py), and
2. the phone is at that gate: GPS within the gate radius (plus some allowance for GPS error),
   accuracy good enough to tell, and not a mock-location provider.

Direction comes from the student's state: no open outing -> tap out, open outing -> tap in.
Every attempt is recorded in gate_scans with its result and the distance from the gate (never
the coordinates), so admins can see rejected attempts too.
"""

import math
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, time, timedelta

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    CampusSettings,
    Gate,
    GateScan,
    HomeLeave,
    InVia,
    KioskPairing,
    Outing,
    ScanDirection,
    ScanResult,
    User,
    Via,
)
from app.schemas import GateScanIn, OutingCreateIn
from app.security.gate_codes import (
    PAIRING_TTL,
    code_is_valid,
    display_pairing_code,
    hash_kiosk_token,
    hash_pairing_code,
    new_kiosk_token,
    new_pairing_code,
    normalize_pairing_code,
    parse_qr,
)
from app.services import home_leave, outings, rules
from app.services.audit_trail import audit
from app.services.safe_return import Back
from app.services.staff import staff_of

EARTH_RADIUS_M = 6_371_000
MAX_ACCURACY_M = 150  # worse than this, GPS cannot say which side of a gate you're on
ACCURACY_ALLOWANCE_CAP_M = 50  # count up to this much GPS error in the student's favour
REPLAY_WINDOW = timedelta(seconds=60)  # a second accepted scan this soon is a double scan
# When an outing left open from an earlier day stops counting as a late return (see
# outing_is_stale).
STALE_PAST_DUE = timedelta(hours=6)
STALE_AFTER_LEAVING = timedelta(hours=18)
# A home leave started with "I've left for home" this recently: a scan is the tap on the way
# out, not the return (see LeaveStarted).
LEAVE_START_GRACE = timedelta(minutes=30)


class ScanRejected(Exception):
    def __init__(self, result: ScanResult, message: str) -> None:
        super().__init__(message)
        self.result = result
        self.message = message


class AlreadyScanned(Exception):
    pass


class StaleOuting(Exception):
    """An outing from an earlier day is still open: ask whether they're coming in or going
    out, instead of counting this scan as the return the gate never saw."""

    def __init__(self, left_at: datetime) -> None:
        super().__init__("stale outing")
        self.left_at = left_at


class LeaveOrTrip(Exception):
    """A tap-out on one of an approved home leave's days: ask whether it's the leave or a
    short trip (owner, 2026-12-15) before anything is written, as for StaleOuting."""

    def __init__(self, leave: HomeLeave) -> None:
        super().__init__("leave or trip")
        self.leave = leave


class LeaveStarted(Exception):
    """A scan while a home leave is under way that can't be its return: the answer "leaving for
    home" (the leave started in the app after the gate asked), or a tap on the way out soon
    after "I've left for home". Nothing is recorded, as for a double scan."""


def leave_just_started(outing: Outing, body: GateScanIn, now: datetime) -> bool:
    """`outing` (open) is a home leave this scan must not end (LeaveStarted)."""
    if outing.home_leave_id is None:
        return False
    if body.purpose == "leave":
        return True
    return outing.out_via is Via.SELF and now - outing.left_at < LEAVE_START_GRACE


@dataclass(frozen=True)
class ScanOutcome:
    direction: ScanDirection
    gate: Gate
    outing: Outing
    # A safe-return share this scan ended: a tap-in's, or (going out again) the share of the
    # earlier day's outing closed as an unrecorded return.
    back: Back | None = None
    alerts: list[int] = field(default_factory=list)  # a tap-in's followers told (send them)


def distance_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance (haversine). Plenty precise at campus scale."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(a))


def gps_problem(gate: Gate, body: GateScanIn) -> tuple[ScanResult, str] | None:
    if body.mocked:
        return ScanResult.MOCK_GPS, "Turn off mock location apps, then scan again."
    if body.accuracy_m > MAX_ACCURACY_M:
        return (
            ScanResult.WEAK_GPS,
            "Your location isn't precise enough. Step outside and try again.",
        )
    away = distance_m(body.lat, body.lng, gate.lat, gate.lng)
    if away > gate.radius_m + min(body.accuracy_m, ACCURACY_ALLOWANCE_CAP_M):
        return (
            ScanResult.TOO_FAR,
            f"You're about {round(away)} m from {gate.name}. Scan at the gate.",
        )
    return None


def outing_is_stale(left_at: datetime, due: datetime, now: datetime) -> bool:
    """An open outing from an earlier day that the student probably came back from long ago
    (they forgot to tap in), so a scan now is more likely them going out again.

    A new IST date alone isn't enough: someone due at 9:30 PM who taps in at 00:20 is simply
    late, and that gate-verified return must count. So it's stale only once it's also well past
    the due time (STALE_PAST_DUE: a night's lateness is hours, the next morning's exit is
    more), or long after leaving (STALE_AFTER_LEAVING: the rules cap an outing at 12 h)."""
    if rules.ist_date(left_at) >= rules.ist_date(now):
        return False
    return now - due >= STALE_PAST_DUE or now - left_at >= STALE_AFTER_LEAVING


IST = timedelta(hours=5, minutes=30)  # the campus clock (no daylight saving)
# Kiosk health: a tablet asks for a code every 20 s (30 s while its gate is off), but its last
# seen time is written at most this often, so a kiosk isn't a database write per poll.
KIOSK_SEEN_EVERY = timedelta(minutes=1)
# No poll for this long (outside quiet hours) and the admin is warned the tablet looks down.
KIOSK_STALE_AFTER = timedelta(minutes=5)


@dataclass(frozen=True)
class QuietHours:
    """Kiosk quiet hours on the campus clock: from `start` up to (not including) `end`. The
    window crosses midnight when `end` is earlier than `start` (23:00 to 05:00)."""

    start: time
    end: time

    def is_quiet(self, now: datetime) -> bool:
        t = _ist(now).time()
        if self.start < self.end:
            return self.start <= t < self.end
        return t >= self.start or t < self.end

    def opens_at(self, now: datetime) -> datetime:
        """The next time the kiosks open (the end of the window) after `now`."""
        local = _ist(now)
        opens = datetime.combine(local.date(), self.end)
        if opens <= local:
            opens += timedelta(days=1)
        return _utc(opens)

    def last_opened(self, now: datetime) -> datetime:
        """When the kiosks last opened, at or before `now`."""
        local = _ist(now)
        opened = datetime.combine(local.date(), self.end)
        if opened > local:
            opened -= timedelta(days=1)
        return _utc(opened)


def _ist(now: datetime) -> datetime:
    """`now` as a naive wall-clock time on the campus clock."""
    return (now.astimezone(UTC) + IST).replace(tzinfo=None)


def _utc(local: datetime) -> datetime:
    return (local - IST).replace(tzinfo=UTC)


def quiet_hours(row: CampusSettings) -> QuietHours | None:
    """None: quiet hours are off (the default)."""
    if row.kiosk_quiet_from is None or row.kiosk_quiet_until is None:
        return None
    return QuietHours(row.kiosk_quiet_from, row.kiosk_quiet_until)


def kiosk_health(gate: Gate, quiet: QuietHours | None, now: datetime) -> str:
    """quiet: inside quiet hours (tablets are meant to be idle). never: no tablet has asked for
    a code since health was recorded. ok: asked recently, or the kiosks only just opened.
    stale: silent too long; the tablet may be off, asleep or offline."""
    if quiet is not None and quiet.is_quiet(now):
        return "quiet"
    if gate.kiosk_seen_at is None:
        return "never"
    if now - gate.kiosk_seen_at <= KIOSK_STALE_AFTER:
        return "ok"
    if quiet is not None and now - quiet.last_opened(now) <= KIOSK_STALE_AFTER:
        return "ok"  # opened moments ago: the tablet wakes up on its own
    return "stale"


def note_kiosk_seen(gate: Gate, now: datetime) -> bool:
    """Records a kiosk poll on `gate` unless one was recorded in the last minute. True when it
    changed (the caller commits)."""
    if gate.kiosk_seen_at is not None and now - gate.kiosk_seen_at < KIOSK_SEEN_EVERY:
        return False
    gate.kiosk_seen_at = now
    return True


async def campus_settings(session: AsyncSession) -> CampusSettings:
    row = await session.get(CampusSettings, 1)
    if row is None:  # created by the migration; recreate if someone deleted it
        row = CampusSettings(id=1)
        session.add(row)
        await session.flush()
        await session.refresh(row)
    return row


async def leave_enabled(session: AsyncSession) -> bool:
    """Whether home leave is switched on. A pure read (campus_settings may insert), so it also
    works in a developer's read-only view as."""
    row = await session.get(CampusSettings, 1)
    return row is not None and row.leave_enabled


async def _record(
    session: AsyncSession,
    user_id: uuid.UUID,
    gate: Gate | None,
    direction: ScanDirection,
    result: ScanResult,
    body: GateScanIn,
    outing_id: uuid.UUID | None = None,
) -> None:
    session.add(
        GateScan(
            user_id=user_id,
            gate_id=gate.id if gate else None,
            direction=direction,
            result=result,
            distance_m=(
                round(distance_m(body.lat, body.lng, gate.lat, gate.lng), 1) if gate else None
            ),
            accuracy_m=round(body.accuracy_m, 1),
            outing_id=outing_id,
        )
    )


async def scan(
    session: AsyncSession,
    user_id: uuid.UUID,
    body: GateScanIn,
    pepper: str,
    *,
    start_safe_return: bool = False,
    web_url: str | None = None,
) -> ScanOutcome:
    """`start_safe_return`: on a tap-out, start safe return (the caller checked its limits).
    `web_url`: on a tap-in, tell the student's followers they're back (outings.mark_return)."""
    now = datetime.now(UTC)
    open_outing = await outings.current(session, user_id)
    direction = ScanDirection.IN if open_outing else ScanDirection.OUT

    async def reject(gate: Gate | None, result: ScanResult, message: str) -> ScanRejected:
        await _record(session, user_id, gate, direction, result, body)
        await session.commit()
        return ScanRejected(result, message)

    parsed = parse_qr(body.qr)
    gate = await session.get(Gate, parsed[0]) if parsed else None
    if parsed is None or gate is None or not code_is_valid(pepper, *parsed, now):
        raise await reject(
            gate, ScanResult.BAD_CODE, "That code isn't valid. Scan the gate screen again."
        )
    if not gate.active:
        raise await reject(gate, ScanResult.GATE_OFF, f"{gate.name} isn't taking scans right now.")
    if problem := gps_problem(gate, body):
        raise await reject(gate, *problem)

    last = (
        await session.execute(
            select(GateScan.scanned_at)
            .where(GateScan.user_id == user_id, GateScan.result == ScanResult.ACCEPTED)
            .order_by(GateScan.scanned_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if last is not None and now - last < REPLAY_WINDOW:
        raise AlreadyScanned  # nothing recorded: the earlier scan already did the work
    if open_outing is not None and leave_just_started(open_outing, body, now):
        raise LeaveStarted  # nothing recorded: the leave is under way

    # Left on an earlier day and never tapped in: probably back long ago. Counting this scan
    # as the return would mark them in while they walk out. A home leave lasts days, so its
    # outing is never stale: a scan is simply the return.
    stale = (
        open_outing is not None
        and open_outing.home_leave_id is None
        and outing_is_stale(open_outing.left_at, open_outing.expected_return_at, now)
    )
    if stale and body.intent is None:
        raise StaleOuting(open_outing.left_at)  # ask (nothing recorded)
    going_out = open_outing is None or (stale and body.intent == "out")

    leave = None
    if going_out:  # leave switched on or off: switching off stops only new bookings
        student = await session.get(User, user_id)
        assert student is not None  # the caller is signed in as this user
        # Only a student's leave starts (staff never act on their own: see set_role).
        if await staff_of(session, student) is None:
            leave = await home_leave.startable(session, student, now)
        if leave is not None and body.purpose is None:
            raise LeaveOrTrip(leave)  # ask home leave or short trip (nothing recorded)

    back = None
    if stale and body.intent == "out":
        closed = await outings.mark_return(
            session, user_id, pepper=pepper, commit=False, via=InVia.UNRECORDED
        )
        if closed is None:  # closed by a simultaneous request; treat as a double scan
            raise AlreadyScanned
        back = closed.back
        direction = ScanDirection.OUT

    told: list[int] = []
    if direction is ScanDirection.IN:
        returned = await outings.mark_return(
            session, user_id, pepper=pepper, gate_id=gate.id, commit=False, web_url=web_url
        )
        if returned is None:  # closed by a simultaneous request; treat as a double scan
            raise AlreadyScanned
        outing, back, told = returned.outing, returned.back, returned.alerts
    else:
        student = await session.get(User, user_id)
        assert student is not None  # the caller is signed in as this user
        try:
            if leave is not None and body.purpose == "leave":
                # Home leave: due back on its end day; the day's rules and safe return don't
                # apply (home_leave.start).
                outing = await home_leave.start(session, student, leave.id, now, gate_id=gate.id)
            else:  # an ordinary outing, a short trip on a leave day included
                outing = await outings.check_out(
                    session,
                    student,
                    OutingCreateIn(destination=body.destination),
                    gate_id=gate.id,
                    commit=False,
                    safe_return_pepper=pepper if start_safe_return else None,
                )
        except rules.Refused as e:  # at the gate, but not allowed out now: worth a log entry
            # The rules refuse before check_out writes anything, but an earlier day's outing
            # closed above (going out again) must stay open: undo that, keep only the log.
            await session.rollback()
            await session.refresh(gate)  # the rollback expired it; the log entry reads it
            raise await reject(gate, ScanResult.NOT_ALLOWED, e.message) from None
    await _record(session, user_id, gate, direction, ScanResult.ACCEPTED, body, outing.id)
    await session.commit()
    await session.refresh(outing)
    return ScanOutcome(direction, gate, outing, back, told)


async def used_gate_ids(session: AsyncSession, gate_id: uuid.UUID | None = None) -> set[uuid.UUID]:
    """Gates some scan or outing names (all of them, or just `gate_id`). A used gate stays for
    the records: removing it would blank the gate on those rows."""
    named = (
        select(GateScan.gate_id.label("id"))
        .union(select(Outing.out_gate_id), select(Outing.in_gate_id))
        .subquery()
    )
    query = select(named.c.id).where(named.c.id.is_not(None))
    if gate_id is not None:
        query = query.where(named.c.id == gate_id)
    return set(await session.scalars(query))


async def gate_for_kiosk(session: AsyncSession, kiosk_token: str) -> Gate | None:
    return (
        await session.execute(
            select(Gate).where(Gate.kiosk_token_hash == hash_kiosk_token(kiosk_token))
        )
    ).scalar_one_or_none()


# ---------- pairing a gate's tablet with a one-time code ----------


async def new_pairing(
    session: AsyncSession, gate: Gate, admin: User, pepper: str, now: datetime
) -> tuple[str, datetime]:
    """A fresh pairing code for `gate`, replacing any earlier one. Returns (code, expires_at);
    the code exists in plain text only in this answer."""
    code = new_pairing_code()
    expires_at = now + PAIRING_TTL
    values = {
        "code_hash": hash_pairing_code(pepper, code),
        "created_by": admin.id,
        "created_at": now,
        "expires_at": expires_at,
    }
    await session.execute(
        insert(KioskPairing)
        .values(gate_id=gate.id, **values)
        .on_conflict_do_update(index_elements=[KioskPairing.gate_id], set_=values)
    )
    audit(session, admin, "gate:pairing-code", gate.name)
    await session.commit()
    return display_pairing_code(code), expires_at


async def redeem_pairing(
    session: AsyncSession, typed: str, pepper: str, now: datetime
) -> tuple[Gate, str] | None:
    """Uses a pairing code: the gate gets a new kiosk token (the old one stops working, as with
    a new kiosk link), returned with the gate. None for a wrong, used or expired code, and for
    one whose admin has since lost admin powers (a new role or a deactivated account): the code
    acts for them, so it lasts only as long as they could still make one.

    The DELETE ... RETURNING takes the code: of two tries at once, only one gets the row."""
    code = normalize_pairing_code(typed)
    if code is None:
        return None
    taken = (
        await session.execute(
            delete(KioskPairing)
            .where(KioskPairing.code_hash == hash_pairing_code(pepper, code))
            .returning(KioskPairing.gate_id, KioskPairing.created_by, KioskPairing.expires_at)
        )
    ).one_or_none()
    if taken is None or taken.expires_at <= now:
        await session.commit()  # an expired code is gone either way
        return None
    gate = await session.get(Gate, taken.gate_id, with_for_update=True)
    admin = await session.get(User, taken.created_by)
    if gate is None or admin is None:  # both cascade-delete the code: can't happen
        await session.rollback()
        return None
    if not (admin.is_admin and admin.active):
        await session.commit()  # the code is gone: it can't come back if they get powers back
        return None
    token, gate.kiosk_token_hash = new_kiosk_token()
    audit(session, admin, "gate:kiosk-token", f"{gate.name} (paired with a code)")
    await session.commit()
    return gate, token


async def delete_expired_pairings(session: AsyncSession, now: datetime) -> int:
    result = await session.execute(delete(KioskPairing).where(KioskPairing.expires_at < now))
    return result.rowcount
