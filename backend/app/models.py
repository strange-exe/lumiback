"""Database schema (M0 core).

Integrity rules live in the database as CHECK / UNIQUE / FK constraints, not only in Python,
so no code path (or manual SQL) can create an inconsistent sharing state.
"""

import enum
import uuid
from datetime import date, datetime, time

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Date,
    DateTime,
    Enum,
    Float,
    ForeignKey,
    Identity,
    Index,
    LargeBinary,
    MetaData,
    String,
    Text,
    Time,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

HASH_BYTES = 32  # SHA-256 / HMAC-SHA256 digest size

# Deterministic constraint names so Alembic migrations are stable and reviewable.
NAMING_CONVENTION = {
    "ix": "ix_%(table_name)s_%(column_0_N_name)s",
    "uq": "uq_%(table_name)s_%(column_0_N_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
    "pk": "pk_%(table_name)s",
}


class Base(DeclarativeBase):
    metadata = MetaData(naming_convention=NAMING_CONVENTION)
    type_annotation_map = {datetime: DateTime(timezone=True)}


def str_enum(cls: type[enum.StrEnum], name: str) -> Enum:
    """VARCHAR + CHECK instead of a native Postgres ENUM: adding a value is a simple migration."""
    return Enum(
        cls,
        name=name,
        native_enum=False,
        create_constraint=True,
        length=16,
        values_callable=lambda e: [m.value for m in e],
    )


def uuid_pk() -> Mapped[uuid.UUID]:
    return mapped_column(primary_key=True, server_default=text("gen_random_uuid()"))


def created_at() -> Mapped[datetime]:
    return mapped_column(server_default=func.now())


def hash_len_check(column: str) -> CheckConstraint:
    return CheckConstraint(f"octet_length({column}) = {HASH_BYTES}", name=f"{column}_len")


class ContactStatus(enum.StrEnum):
    PENDING = "pending"
    ACCEPTED = "accepted"


class ShareSource(enum.StrEnum):
    OUTING = "outing"
    TAB_LIVE = "tab_live"
    PAIRING = "pairing"
    MANUAL = "manual"
    APP = "app"  # started in the mobile app; runs in the background until it ends


class EndsWhen(enum.StrEnum):
    UNTIL_RETURN = "until_return"
    TAB_CLOSED = "tab_closed"
    UNTIL_REVOKED = "until_revoked"
    DURATION = "duration"


class SessionStatus(enum.StrEnum):
    ACTIVE = "active"
    ENDED = "ended"
    REVOKED = "revoked"


class ViewerStatus(enum.StrEnum):
    PENDING = "pending"
    GRANTED = "granted"
    REVOKED = "revoked"


class AccessChannel(enum.StrEnum):
    HTTP = "http"
    WS = "ws"
    ADMIN = "admin"  # an admin following up a late student's escalation (no viewer row)


class UserRole(enum.StrEnum):
    STUDENT = "student"
    # The hostel office for their assigned hostels only (WardenHostel): outing requests,
    # escalations, who's out and gate scans for those students, and the hostels' contact.
    WARDEN = "warden"
    # Every hostel's students, like an admin, and the outing rules (rule sets, holidays,
    # which rules each hostel follows). Not gates, roles or settings.
    HEAD_WARDEN = "head_warden"
    ADMIN = "admin"  # everything, campus-wide: rules, gates, people, settings
    # Every admin power, plus a read-only view of any other role's screens (X-View-As-Role,
    # with the developer's own data). Granted
    # only by scripts/make_developer.py; the dashboard can't give, change or remove it.
    DEVELOPER = "developer"


# Roles that pass every admin check. "Last admin" guards count UserRole.ADMIN only: a
# developer isn't campus staff, so an admin is always left to run the campus.
ADMIN_ROLES = frozenset({UserRole.ADMIN, UserRole.DEVELOPER})


class Via(enum.StrEnum):
    """How an outing was opened or closed: logged in the app, or scanned at a gate."""

    SELF = "self"
    GATE = "gate"


class InVia(enum.StrEnum):
    """How an outing was closed: the two ways above, or by the hostel office.

    STAFF: the office recorded the return (or a corrected time). UNRECORDED: the student
    tapped out again at a gate while an earlier day's outing was still open, so it was closed
    without knowing when they really came back; the office can fix the time."""

    SELF = "self"
    GATE = "gate"
    STAFF = "staff"
    UNRECORDED = "unrecorded"


class LateReply(enum.StrEnum):
    """A late student's answer to the "are you OK?" alert."""

    ON_MY_WAY = "on_my_way"
    SAFE = "safe"


class ScanDirection(enum.StrEnum):
    OUT = "out"
    IN = "in"


class ScanResult(enum.StrEnum):
    ACCEPTED = "accepted"
    BAD_CODE = "bad_code"  # unknown gate, wrong or expired rotating code
    GATE_OFF = "gate_off"  # gate deactivated by an admin
    TOO_FAR = "too_far"  # GPS says the phone is not at the gate
    WEAK_GPS = "weak_gps"  # accuracy too poor to tell
    MOCK_GPS = "mock_gps"  # Android reports a mock-location provider
    NOT_ALLOWED = "not_allowed"  # at the gate, but the outing rules don't allow it now


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        # Stored normalized; the DB enforces it so uniqueness is case-insensitive by construction.
        CheckConstraint("email = lower(email)", name="email_lowercase"),
        CheckConstraint(
            "emergency_email = lower(emergency_email)", name="emergency_email_lowercase"
        ),
        # Students and Scans filtered by the student's hostel. (No index by name or role: see
        # migration 0035 for why.)
        Index("ix_users_hostel_name", "hostel_id", "name"),
        # The office's "contains" searches (pg_trgm, migration 0035); the name and roll number
        # ones are below the class (they index expressions).
        Index(
            "ix_users_email_trgm",
            "email",
            postgresql_using="gin",
            postgresql_ops={"email": "gin_trgm_ops"},
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    role: Mapped[UserRole] = mapped_column(
        str_enum(UserRole, "user_role"), server_default=UserRole.STUDENT.value
    )
    name: Mapped[str] = mapped_column(String(100))
    email: Mapped[str] = mapped_column(String(254), unique=True)
    password_hash: Mapped[str] = mapped_column(Text)
    roll_no: Mapped[str | None] = mapped_column(String(32))
    hostel: Mapped[str | None] = mapped_column(String(64))  # free text from sign-up (legacy)
    # The hostel decides the outing rules (via its rule set). Until a student picks one, the
    # campus default rule set applies.
    hostel_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("hostels.id", ondelete="SET NULL")
    )
    # Contacts for escalations and the weekend form (entered once, prefilled on forms).
    phone: Mapped[str | None] = mapped_column(String(16))
    emergency_name: Mapped[str | None] = mapped_column(String(80))
    emergency_relation: Mapped[str | None] = mapped_column(String(40))
    emergency_phone: Mapped[str | None] = mapped_column(String(16))
    # Optional: lets the student choose "safe return" at check-out (the contact is emailed a
    # watch link for that outing). Never emailed otherwise.
    emergency_email: Mapped[str | None] = mapped_column(String(254))
    email_verified_at: Mapped[datetime | None]
    # When the office last changed the address. Proof of an earlier address isn't proof of
    # this one: it counts as confirmed again once a link sent to it is used (email_confirmed).
    email_changed_at: Mapped[datetime | None]
    # Turned off by the hostel office: can't sign in, refresh or get pushes; history is kept.
    deactivated_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = created_at()

    @property
    def email_verified(self) -> bool:
        return self.email_verified_at is not None

    @property
    def email_confirmed(self) -> bool:
        """The current address (not only an earlier one) proved it reaches the student."""
        if self.email_verified_at is None:
            return False
        return self.email_changed_at is None or self.email_verified_at > self.email_changed_at

    @property
    def active(self) -> bool:
        return self.deactivated_at is None

    @property
    def is_admin(self) -> bool:
        """Admin powers: admins and developers."""
        return self.role in ADMIN_ROLES


# The searches' own expressions (services/admin.py `_anyone_matching`, `name_or_roll`): an
# index on anything else is never used for them.
Index(
    "ix_users_name_trgm",
    func.lower(User.name).label("name_lower"),
    postgresql_using="gin",
    postgresql_ops={"name_lower": "gin_trgm_ops"},
)
Index(
    "ix_users_roll_no_trgm",
    func.lower(func.coalesce(User.roll_no, "")).label("roll_no_lower"),
    postgresql_using="gin",
    postgresql_ops={"roll_no_lower": "gin_trgm_ops"},
)


class Outing(Base):
    """A student's trip out of the hostel. Status (out / overdue / returned) is derived from
    the timestamps when read, never stored, so it cannot go stale."""

    __tablename__ = "outings"
    __table_args__ = (
        CheckConstraint("expected_return_at > left_at", name="expected_after_leaving"),
        CheckConstraint(
            "returned_at IS NULL OR returned_at >= left_at", name="returned_after_leaving"
        ),
        # Every outing names its student: the account, or (once it's deleted) the snapshot.
        CheckConstraint(
            "student_id IS NOT NULL OR (detached_at IS NOT NULL AND student_name IS NOT NULL)",
            name="owned_or_detached",
        ),
        # Running late: once per outing, 15, 30 or 60 minutes, and the due time is exactly the
        # original plus that (services/running_late.py; migration 0031).
        CheckConstraint(
            "(running_late_minutes IS NULL AND running_late_at IS NULL "
            "AND original_return_at IS NULL AND running_late_reason IS NULL) "
            "OR (running_late_minutes IN (15, 30, 60) AND running_late_at IS NOT NULL "
            "AND original_return_at IS NOT NULL "
            "AND expected_return_at = original_return_at "
            "+ running_late_minutes * interval '1 minute')",
            name="running_late_once_within_cap",
        ),
        # At most one open outing per student, enforced by the database (no double check-out,
        # even with two simultaneous requests).
        Index(
            "uq_outings_one_open_per_student",
            "student_id",
            unique=True,
            postgresql_where=text("returned_at IS NULL"),
        ),
        Index("ix_outings_student_left", "student_id", "left_at"),
        # The hostel office's register, CSV and escalations, by the hostel at the time.
        Index("ix_outings_hostel_left", "hostel_id", "left_at"),
        # "Was this approval used?" (requests queue, profile checks, the sweep).
        Index("ix_outings_request_id", "request_id"),
        # The campus-wide register by day (admins and head wardens: no hostel filter).
        Index("ix_outings_left_at", "left_at"),
        # Which gates are in use (a used gate can't be removed), and SET NULL when one is.
        Index("ix_outings_out_gate_id", "out_gate_id"),
        Index("ix_outings_in_gate_id", "in_gate_id"),
        # The sweep's purge of deleted accounts' outings.
        Index(
            "ix_outings_detached_at",
            "detached_at",
            postgresql_where=text("detached_at IS NOT NULL"),
        ),
        # A home leave starts once: a replayed scan or a second tap can't open it twice.
        Index(
            "uq_outings_home_leave_id",
            "home_leave_id",
            unique=True,
            postgresql_where=text("home_leave_id IS NOT NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    # None once the student deleted their account: the outing stays with the hostel's record
    # (see detached_at) instead of disappearing from the office's register and escalations.
    student_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    destination: Mapped[str | None] = mapped_column(String(100))
    purpose: Mapped[str | None] = mapped_column(String(200))
    left_at: Mapped[datetime] = mapped_column(server_default=func.now())
    expected_return_at: Mapped[datetime]
    returned_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = created_at()
    out_via: Mapped[Via] = mapped_column(str_enum(Via, "outing_via"), server_default=Via.SELF.value)
    in_via: Mapped[InVia | None] = mapped_column(str_enum(InVia, "outing_in_via"))
    out_gate_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("gates.id", ondelete="SET NULL")
    )
    in_gate_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("gates.id", ondelete="SET NULL")
    )
    # When the "you're late, are you OK?" alert went out (once per outing).
    overdue_notified_at: Mapped[datetime | None]
    # The approved weekend/holiday request this outing was allowed by.
    request_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("outing_requests.id", ondelete="SET NULL")
    )
    # The home leave this outing is (it started the leave; due back on the leave's end day).
    home_leave_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("home_leaves.id", ondelete="SET NULL")
    )
    # The student's hostel when they went out: records stay with that hostel's office (and its
    # wardens) even if the student moves later. None: no hostel chosen, or the hostel was deleted.
    hostel_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("hostels.id", ondelete="SET NULL")
    )
    # Late follow-up: the "are you OK?" alert goes out at 30 min late (overdue_notified_at);
    # the student's answer, if any. No answer within minutes and it's escalated.
    late_reply: Mapped[LateReply | None] = mapped_column(str_enum(LateReply, "late_reply"))
    late_replied_at: Mapped[datetime | None]
    # Safe return (ticked at check-out): the outing-linked share the emergency contact follows,
    # and the address it was emailed to (a snapshot, cleared once the student is back).
    safe_return_session_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("share_sessions.id", ondelete="SET NULL")
    )
    safe_return_email: Mapped[str | None] = mapped_column(String(254))
    # Running late (told the office before the late alert): the due time before the move, how
    # many minutes it moved, the student's optional reason (the office sees it, followers only
    # the new time), and when. expected_return_at is the moved time.
    original_return_at: Mapped[datetime | None]
    running_late_minutes: Mapped[int | None]
    running_late_reason: Mapped[str | None] = mapped_column(String(120))
    running_late_at: Mapped[datetime | None]
    # Set when the student deleted their account: who it was (name and roll no. then), and when.
    # The sweep purges the outing once the campus retention period has passed since then.
    student_name: Mapped[str | None] = mapped_column(String(100))
    student_roll_no: Mapped[str | None] = mapped_column(String(32))
    detached_at: Mapped[datetime | None]


class DayType(enum.StrEnum):
    WEEKDAY = "weekday"
    SATURDAY = "saturday"
    SUNDAY = "sunday"
    HOLIDAY = "holiday"


class RuleSet(Base):
    """A named set of outing rules ("Boys' hostels"), shared by the hostels that follow it."""

    __tablename__ = "rule_sets"

    id: Mapped[uuid.UUID] = uuid_pk()
    name: Mapped[str] = mapped_column(String(60), unique=True)
    created_at: Mapped[datetime] = created_at()


class DayRule(Base):
    """One day type's rules in a rule set. Times are on the campus clock (IST)."""

    __tablename__ = "day_rules"
    __table_args__ = (
        CheckConstraint("return_by > opens_at", name="window_order"),
        CheckConstraint("max_minutes IS NULL OR max_minutes BETWEEN 30 AND 720", name="max_range"),
        CheckConstraint(
            "no_form_from IS NULL OR "
            "(needs_form AND no_form_from >= opens_at AND no_form_from < return_by)",
            name="no_form_order",
        ),
    )

    rule_set_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("rule_sets.id", ondelete="CASCADE"), primary_key=True
    )
    day_type: Mapped[DayType] = mapped_column(str_enum(DayType, "day_type"), primary_key=True)
    opens_at: Mapped[time] = mapped_column(Time)  # earliest tap-out
    return_by: Mapped[time] = mapped_column(Time)  # latest normal return
    max_minutes: Mapped[int | None]  # longest outing; None: the window is the limit
    needs_form: Mapped[bool] = mapped_column(server_default=text("false"))
    # On form days: from this time until return_by, outings need no form and have no maximum
    # (e.g. boys' Sunday evenings work like weekday evenings).
    no_form_from: Mapped[time | None] = mapped_column(Time)


class Hostel(Base):
    """A hostel, the rule set it follows, and who to call about its students."""

    __tablename__ = "hostels"

    id: Mapped[uuid.UUID] = uuid_pk()
    name: Mapped[str] = mapped_column(String(60), unique=True)
    rule_set_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("rule_sets.id", ondelete="RESTRICT"))
    warden_name: Mapped[str | None] = mapped_column(String(80))
    warden_phone: Mapped[str | None] = mapped_column(String(16))
    created_at: Mapped[datetime] = created_at()


class Holiday(Base):
    """A date with holiday rules (form + weekend-style window), whatever weekday it falls on."""

    __tablename__ = "holidays"

    day: Mapped[date] = mapped_column(Date, primary_key=True)
    name: Mapped[str] = mapped_column(String(60))


class RequestStatus(enum.StrEnum):
    PENDING = "pending"
    APPROVED = "approved"
    DECLINED = "declined"
    CANCELLED = "cancelled"


class LeaveStatus(enum.StrEnum):
    """A home leave booking. Not RequestStatus: an unanswered or unused leave expires. Whether
    the student is away, overdue or back comes from the linked outing, never stored."""

    PENDING = "pending"
    APPROVED = "approved"
    DECLINED = "declined"
    CANCELLED = "cancelled"
    EXPIRED = "expired"


class CorrectionKind(enum.StrEnum):
    RETURN = "return"  # close an open outing at the stated time
    RETURN_TIME = "return_time"  # change when a closed outing ended
    CANCEL = "cancel"  # a mistaken tap: the trip never happened


class OutingCorrection(Base):
    """A change to an outing's record, with the old and new times kept. The hostel office
    applies one directly (status approved, decided_by = asked_by); a student only asks, and
    staff covering the outing's hostel approve or decline."""

    __tablename__ = "outing_corrections"
    __table_args__ = (
        CheckConstraint("kind = 'cancel' OR returned_at IS NOT NULL", name="time_unless_cancel"),
        # One open question per outing at a time.
        Index(
            "uq_outing_corrections_one_pending",
            "outing_id",
            unique=True,
            postgresql_where=text("status = 'pending'"),
        ),
        Index("ix_outing_corrections_status_created", "status", "created_at"),
        # A student's record lists each outing's corrections.
        Index("ix_outing_corrections_outing_id", "outing_id"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    outing_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("outings.id", ondelete="CASCADE"))
    kind: Mapped[CorrectionKind] = mapped_column(str_enum(CorrectionKind, "correction_kind"))
    status: Mapped[RequestStatus] = mapped_column(
        str_enum(RequestStatus, "correction_status"), server_default=RequestStatus.PENDING.value
    )
    returned_at: Mapped[datetime | None]  # the time asked for (none for a cancel)
    reason: Mapped[str] = mapped_column(String(300))
    # What the record said before (set when applied).
    old_returned_at: Mapped[datetime | None]
    old_in_via: Mapped[InVia | None] = mapped_column(str_enum(InVia, "correction_old_in_via"))
    asked_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    by_staff: Mapped[bool] = mapped_column(server_default=text("false"))
    decided_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    decided_at: Mapped[datetime | None]
    note: Mapped[str | None] = mapped_column(String(300))  # staff's reply to a student's ask
    created_at: Mapped[datetime] = created_at()


class OutingRequest(Base):
    """The weekend/holiday outing form: sent on the day, approved by an admin before tap-out.
    Contacts are a snapshot (what the student gave for this outing)."""

    __tablename__ = "outing_requests"
    __table_args__ = (
        CheckConstraint(
            "requested_minutes IS NULL OR requested_minutes BETWEEN 30 AND 720",
            name="requested_range",
        ),
        # One live request per student per day: a declined or cancelled one can be replaced,
        # and so can an approved one once its outing is taken (asking for another outing).
        Index(
            "uq_outing_requests_one_live_per_day",
            "student_id",
            "day",
            unique=True,
            postgresql_where=text("status IN ('pending', 'approved') AND used_at IS NULL"),
        ),
        Index("ix_outing_requests_status_created", "status", "created_at"),
        Index("ix_outing_requests_day", "day"),  # the sweep clears past days' requests
        # A student's record pages their requests, newest first.
        Index("ix_outing_requests_student_created", "student_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    # None once the student deleted their account: only a request an outing used is kept then
    # (the approval behind the hostel's record of that outing); the rest go with the account.
    student_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    day: Mapped[date] = mapped_column(Date)  # the IST date it is for (always the day it's sent)
    purpose: Mapped[str] = mapped_column(String(200))
    phone: Mapped[str] = mapped_column(String(16))
    emergency_name: Mapped[str] = mapped_column(String(80))
    emergency_relation: Mapped[str] = mapped_column(String(40))
    emergency_phone: Mapped[str] = mapped_column(String(16))
    requested_minutes: Mapped[int | None]  # shorter than the day's max, if the student wants
    status: Mapped[RequestStatus] = mapped_column(
        str_enum(RequestStatus, "request_status"), server_default=RequestStatus.PENDING.value
    )
    decided_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    decided_at: Mapped[datetime | None]
    note: Mapped[str | None] = mapped_column(String(200))  # e.g. why it was declined
    # When an outing took this approval (also recorded as outings.request_id). Stored too so
    # the one-live-request index can let the student ask for another outing afterwards.
    used_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = created_at()
    # Still pending after the campus's reminder time: the hostel's wardens were reminded
    # (once). After the backup time: the head wardens were told they may decide it (once).
    reminded_at: Mapped[datetime | None]
    backup_notified_at: Mapped[datetime | None]


class HomeLeave(Base):
    """Multi-day home leave: booked by the student, decided by their hostel's office. Once it
    starts it becomes an ordinary open outing (outings.home_leave_id), so lateness, escalation
    and the return work as for any outing. campus_settings.leave_enabled stops new bookings
    only."""

    __tablename__ = "home_leaves"
    __table_args__ = (
        # 1 to 15 nights (owner, 2026-12-01). "At most 30 days ahead" depends on today, so the
        # service checks it.
        CheckConstraint("end_day > start_day AND end_day - start_day <= 15", name="nights_range"),
        CheckConstraint(
            "status IN ('pending', 'approved') OR closed_at IS NOT NULL", name="closed_when_final"
        ),
        CheckConstraint(
            "status <> 'approved' OR decided_at IS NOT NULL", name="approved_has_decider"
        ),
        # One open leave per student: no overlapping or second bookings, even with two
        # simultaneous requests.
        Index(
            "uq_home_leaves_one_open_per_student",
            "student_id",
            unique=True,
            postgresql_where=text("closed_at IS NULL"),
        ),
        Index("ix_home_leaves_status_created", "status", "created_at"),  # queue, reminders
        Index("ix_home_leaves_hostel_start", "hostel_id", "start_day"),  # office lists
        Index("ix_home_leaves_student_created", "student_id", "created_at"),  # a student's record
        # The sweep's purge of closed leaves no outing used.
        Index(
            "ix_home_leaves_closed_at",
            "closed_at",
            postgresql_where=text("closed_at IS NOT NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    # None once the student deleted their account: only a leave an outing used is kept then.
    student_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    # The student's hostel when they booked: its office decides (staff.covers_hostel).
    hostel_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("hostels.id", ondelete="SET NULL")
    )
    # IST calendar days; nights = end_day - start_day.
    start_day: Mapped[date] = mapped_column(Date)
    end_day: Mapped[date] = mapped_column(Date)
    destination: Mapped[str] = mapped_column(String(100))
    reason: Mapped[str | None] = mapped_column(String(200))
    # When the student declared that a parent or guardian knows (required to book).
    parent_knows_at: Mapped[datetime]
    status: Mapped[LeaveStatus] = mapped_column(
        str_enum(LeaveStatus, "home_leave_status"), server_default=LeaveStatus.PENDING.value
    )
    decided_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    decided_at: Mapped[datetime | None]
    note: Mapped[str | None] = mapped_column(String(200))
    # Ticked by the decider when they phoned the parent (optional).
    called_parent: Mapped[bool] = mapped_column(server_default=text("false"))
    # The office moved the end day: the first booked end day, who moved it last, and when.
    original_end_day: Mapped[date | None] = mapped_column(Date)
    end_changed_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    end_changed_at: Mapped[datetime | None]
    # One-shot alerts: the hostel's wardens reminded, the head wardens told, the student
    # reminded on the end day.
    reminded_at: Mapped[datetime | None]
    backup_notified_at: Mapped[datetime | None]
    due_reminded_at: Mapped[datetime | None]
    # Declined, cancelled, expired, or the leave's outing ended.
    closed_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = created_at()


class Escalation(Base):
    """A late student who didn't answer the "are you OK?" alert: for an admin to follow up."""

    __tablename__ = "escalations"

    id: Mapped[uuid.UUID] = uuid_pk()
    outing_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("outings.id", ondelete="CASCADE"), unique=True
    )
    created_at: Mapped[datetime] = created_at()
    resolved_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    resolved_at: Mapped[datetime | None]
    note: Mapped[str | None] = mapped_column(String(200))
    # Follow-up (services/escalations.py): who said "I'm on it", when the office was last
    # re-alerted while nobody had, how many times, and when it went to the head wardens.
    claimed_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    claimed_at: Mapped[datetime | None]
    realerted_at: Mapped[datetime | None]
    realerts: Mapped[int] = mapped_column(server_default=text("0"))
    handed_over_at: Mapped[datetime | None]


class CallOutcome(enum.StrEnum):
    REACHED_STUDENT = "reached_student"
    REACHED_CONTACT = "reached_contact"  # the emergency contact (the guardian was told)
    NO_ANSWER = "no_answer"
    LEFT_MESSAGE = "left_message"


class EscalationCall(Base):
    """One call the office logged while following up an escalation. Deleted with it."""

    __tablename__ = "escalation_calls"

    id: Mapped[uuid.UUID] = uuid_pk()
    escalation_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("escalations.id", ondelete="CASCADE"), index=True
    )
    by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    outcome: Mapped[CallOutcome] = mapped_column(str_enum(CallOutcome, "call_outcome"))
    note: Mapped[str | None] = mapped_column(String(200))
    at: Mapped[datetime] = created_at()


class HelpRequest(Base):
    """A student out on an outing pressed Help. One location fix, if the phone gave one (never
    tracking); the sweep clears the coordinates a day later and deletes the row with the
    campus retention period, like a handled escalation."""

    __tablename__ = "help_requests"
    __table_args__ = (
        CheckConstraint("lat BETWEEN -90 AND 90", name="lat_range"),
        CheckConstraint("lng BETWEEN -180 AND 180", name="lng_range"),
        CheckConstraint("accuracy_m >= 0", name="accuracy_non_negative"),
        CheckConstraint(
            "(lat IS NULL) = (lng IS NULL) AND (lat IS NULL) = (accuracy_m IS NULL)",
            name="fix_complete",
        ),
        Index("ix_help_requests_hostel_created", "hostel_id", "created_at"),
        Index("ix_help_requests_created_at", "created_at"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    student_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    outing_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("outings.id", ondelete="SET NULL"), index=True
    )
    # The outing's hostel (the student's when they went out): its office answers.
    hostel_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("hostels.id", ondelete="SET NULL")
    )
    lat: Mapped[float | None] = mapped_column(Float)
    lng: Mapped[float | None] = mapped_column(Float)
    accuracy_m: Mapped[float | None] = mapped_column(Float)
    mocked: Mapped[bool] = mapped_column(server_default=text("false"))
    created_at: Mapped[datetime] = created_at()
    handled_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    handled_at: Mapped[datetime | None]
    note: Mapped[str | None] = mapped_column(String(200))


class OutboxMode(enum.StrEnum):
    PUSH = "push"  # the user's phones (nothing if they have none)
    EMAIL = "email"  # one address
    # Push; a user with no app on any phone is emailed instead, and so is an urgent message
    # that reached no phone (see push.notify_or_email).
    PUSH_OR_EMAIL = "push_or_email"


class AlertOutbox(Base):
    """Alerts waiting to be sent: late alerts, escalation messages, request reminders, office
    notices, help alerts. Written in the same transaction as the change that causes them, so a
    crash or a failed send never loses one; services/outbox.py sends them after the commit and
    retries with backoff. `key` makes each alert idempotent: enqueuing it twice is a no-op."""

    __tablename__ = "alert_outbox"
    __table_args__ = (
        CheckConstraint("user_id IS NOT NULL OR mode = 'email'", name="push_has_user"),
        CheckConstraint("attempts >= 0", name="attempts_non_negative"),
        Index(
            "ix_alert_outbox_due",
            "next_attempt_at",
            postgresql_where=text("sent_at IS NULL AND failed_at IS NULL"),
        ),
        Index("ix_alert_outbox_created_at", "created_at"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    key: Mapped[str] = mapped_column(String(200), unique=True)
    kind: Mapped[str] = mapped_column(String(32))
    mode: Mapped[OutboxMode] = mapped_column(str_enum(OutboxMode, "outbox_mode"))
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    # {"push": {title, body, url, channel, urgent}, "email": {to, subject, body, html}};
    # emptied once sent or given up on (it may hold an address or a location).
    payload: Mapped[dict] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    attempts: Mapped[int] = mapped_column(server_default=text("0"))
    next_attempt_at: Mapped[datetime] = mapped_column(server_default=func.now())
    sent_at: Mapped[datetime | None]
    failed_at: Mapped[datetime | None]  # gave up after outbox.MAX_ATTEMPTS
    last_error: Mapped[str | None] = mapped_column(String(200))
    created_at: Mapped[datetime] = created_at()


class CampusSettings(Base):
    """One row of campus-wide settings, edited by admins."""

    __tablename__ = "campus_settings"
    __table_args__ = (
        CheckConstraint("id = 1", name="single_row"),
        CheckConstraint("scan_retention_days BETWEEN 7 AND 730", name="retention_range"),
        # Quiet hours are both times or neither (off), and never an empty or whole-day window.
        CheckConstraint(
            "(kiosk_quiet_from IS NULL) = (kiosk_quiet_until IS NULL) "
            "AND (kiosk_quiet_from IS NULL OR kiosk_quiet_from <> kiosk_quiet_until)",
            name="kiosk_quiet_pair",
        ),
        CheckConstraint(
            "request_remind_minutes BETWEEN 5 AND 240 AND request_backup_minutes BETWEEN 5 AND 240 "
            "AND escalation_realert_minutes BETWEEN 5 AND 240 "
            "AND escalation_takeover_minutes BETWEEN 5 AND 240",
            name="alert_timings_range",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True, server_default=text("1"))
    # Superseded by rule sets (kept one release for app versions that still read /campus.curfew).
    curfew: Mapped[time] = mapped_column(Time, server_default=text("'21:30'"))
    # Rules for students who haven't picked a hostel yet.
    default_rule_set_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("rule_sets.id", ondelete="SET NULL")
    )
    scan_retention_days: Mapped[int] = mapped_column(server_default=text("180"))
    # Kiosk quiet hours (IST): the gate tablets show when they open again and stop asking the
    # API for codes, so the free host can sleep. Off (both None) unless an admin sets them:
    # late returns tap in at night. The window may cross midnight (23:00 to 05:00).
    kiosk_quiet_from: Mapped[time | None] = mapped_column(Time)
    kiosk_quiet_until: Mapped[time | None] = mapped_column(Time)
    # Follow-up timings, in minutes (owner's defaults, 2026-11-07): remind the hostel's wardens
    # of a pending request, then tell the head wardens they may decide it; re-alert the office
    # while nobody has claimed an escalation, then hand it to the head wardens.
    request_remind_minutes: Mapped[int] = mapped_column(server_default=text("15"))
    request_backup_minutes: Mapped[int] = mapped_column(server_default=text("30"))
    escalation_realert_minutes: Mapped[int] = mapped_column(server_default=text("15"))
    escalation_takeover_minutes: Mapped[int] = mapped_column(server_default=text("30"))
    # Multi-day home leave (owner, 2026-12-01): off until the campus's leave rules are in.
    leave_enabled: Mapped[bool] = mapped_column(server_default=text("false"))
    updated_at: Mapped[datetime] = created_at()


class Gate(Base):
    """A campus gate with a kiosk showing a rotating QR code. Keeps only the kiosk token hash."""

    __tablename__ = "gates"
    __table_args__ = (
        hash_len_check("kiosk_token_hash"),
        CheckConstraint("radius_m BETWEEN 10 AND 500", name="radius_range"),
        CheckConstraint("lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180", name="coordinates"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    name: Mapped[str] = mapped_column(String(80), unique=True)
    lat: Mapped[float] = mapped_column(Float)
    lng: Mapped[float] = mapped_column(Float)
    radius_m: Mapped[int] = mapped_column(server_default=text("75"))
    kiosk_token_hash: Mapped[bytes] = mapped_column(LargeBinary, unique=True)
    active: Mapped[bool] = mapped_column(server_default=text("true"))
    created_at: Mapped[datetime] = created_at()
    # When the gate's tablet last asked for a code (kiosk health), written at most once a
    # minute (services/gates.py KIOSK_SEEN_EVERY). None: never since this was added.
    kiosk_seen_at: Mapped[datetime | None]


class KioskPairing(Base):
    """A one-time code that pairs a gate's tablet: an admin makes it on Admin, Gates, and it is
    typed on the tablet's /kiosk page, which then gets the gate's kiosk token. No admin signs in
    on the tablet and no link goes through a messenger.

    One live code per gate (a newer one replaces it). Only HMAC(CODE_PEPPER, "kiosk-pair:" code)
    is stored. Deleted when used, with its gate, with the admin who made it, and by the sweep
    once expired (security/gate_codes.py PAIRING_TTL).
    """

    __tablename__ = "kiosk_pairings"
    __table_args__ = (
        hash_len_check("code_hash"),
        CheckConstraint("expires_at > created_at", name="expires_after_create"),
    )

    gate_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("gates.id", ondelete="CASCADE"), primary_key=True
    )
    code_hash: Mapped[bytes] = mapped_column(LargeBinary, unique=True)
    created_by: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    expires_at: Mapped[datetime] = mapped_column(index=True)
    created_at: Mapped[datetime] = created_at()


class GateScan(Base):
    """Every scan attempt, accepted or not. Stores the distance from the gate, never the
    phone's coordinates (data minimisation: admins need "was at the gate", not a location)."""

    __tablename__ = "gate_scans"
    __table_args__ = (
        Index("ix_gate_scans_scanned", "scanned_at"),
        Index("ix_gate_scans_user_scanned", "user_id", "scanned_at"),
        Index("ix_gate_scans_gate_id", "gate_id"),  # used gates; SET NULL on removal
        Index("ix_gate_scans_result_id", "result", "id"),  # Scans filtered by result
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    gate_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("gates.id", ondelete="SET NULL"))
    direction: Mapped[ScanDirection] = mapped_column(str_enum(ScanDirection, "scan_direction"))
    result: Mapped[ScanResult] = mapped_column(str_enum(ScanResult, "scan_result"))
    distance_m: Mapped[float | None] = mapped_column(Float)
    accuracy_m: Mapped[float | None] = mapped_column(Float)
    outing_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("outings.id", ondelete="SET NULL")
    )
    scanned_at: Mapped[datetime] = created_at()


class PushToken(Base):
    """An Expo push token for one installed app. A token moves to whoever signed in last."""

    __tablename__ = "push_tokens"

    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    token: Mapped[str] = mapped_column(String(255), unique=True)
    platform: Mapped[str] = mapped_column(String(16))
    # Notification channels the student switched off in the app (e.g. "follow-requests").
    muted: Mapped[list[str]] = mapped_column(ARRAY(String(32)), server_default=text("'{}'"))
    # The sign-in (refresh-token family) that registered it: signing that device out drops it,
    # so a lost phone stops getting notifications. Null for apps that registered before.
    family_id: Mapped[uuid.UUID | None] = mapped_column(index=True)
    # The app draws the update announcement itself (its background task, apps after 1.20.0),
    # so it gets a data-only push and the notice keeps its buttons with the app closed. Older
    # apps have no task: they get the visible push. Set again at every registration.
    draws_updates: Mapped[bool] = mapped_column(server_default=text("false"))
    # The app created the "Hostel board" notification channel, so board posts are pushed here.
    # Older apps have no such channel (Android would drop the push or show it in a fallback
    # channel the student can't mute). Set again at every registration.
    board: Mapped[bool] = mapped_column(server_default=text("false"))
    # The app created the "Safety alerts" channel, so safety messages (late check, escalations,
    # Help, call requests, recalls) go there; older apps get them on "Return reminders". Set
    # again at every registration.
    safety: Mapped[bool] = mapped_column(server_default=text("false"))
    # The app draws the late check itself (its background task), with On my way and I'm safe
    # buttons that answer it without opening the app, so it can get that alert data-only (with
    # push.LATE_CHECK_DRAWN_BY_APP on). Set again at every registration.
    draws_checks: Mapped[bool] = mapped_column(server_default=text("false"))
    created_at: Mapped[datetime] = created_at()
    last_seen_at: Mapped[datetime] = mapped_column(server_default=func.now())


class PushTicket(Base):
    """A push Expo accepted but hasn't confirmed yet. The sweep asks Expo for its receipt about
    15 minutes later, prunes the token if the phone is gone, and deletes the row. Kept in the
    database (not memory) so a restart or the free tier's sleep doesn't lose it."""

    __tablename__ = "push_tickets"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)  # Expo's ticket id
    token: Mapped[str] = mapped_column(String(255))  # no FK: the token may be gone by then
    created_at: Mapped[datetime] = mapped_column(server_default=func.now(), index=True)
    checked_at: Mapped[datetime | None]  # last time Expo had no receipt for it yet


class WardenHostel(Base):
    """A hostel a warden looks after. Only users with the warden role have rows here."""

    __tablename__ = "warden_hostels"

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    hostel_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("hostels.id", ondelete="CASCADE"), primary_key=True, index=True
    )


class AdminAudit(Base):
    """Who changed what in the admin area (roles, gates, kiosk tokens, settings)."""

    __tablename__ = "admin_audit"

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    actor_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    action: Mapped[str] = mapped_column(String(40))
    target: Mapped[str] = mapped_column(String(160))
    at: Mapped[datetime] = created_at()


class Announcement(Base):
    """An update announcement a developer sent (wave 5): the history under the announce form.
    Written in the same transaction as its admin_audit row. Rows from before wave 5 were copied
    from the audit log (title only: no kind, body, audience or count was kept then)."""

    __tablename__ = "announcements"

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    actor_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), index=True
    )
    kind: Mapped[str | None] = mapped_column(String(16))  # feature, fix, maintenance, notice
    title: Mapped[str] = mapped_column(String(50))
    body: Mapped[str | None] = mapped_column(String(140))
    image: Mapped[str | None] = mapped_column(String(40))  # a banner's name (api/admin.py)
    roles: Mapped[list[str] | None] = mapped_column(ARRAY(String(16)))  # None: everyone
    devices: Mapped[int | None]  # phones it was going to when sent
    at: Mapped[datetime] = created_at()


class BoardCategory(enum.StrEnum):
    TIMINGS = "timings"
    MESS = "mess"
    LAUNDRY = "laundry"
    MAINTENANCE = "maintenance"
    GENERAL = "general"


class BoardPost(Base):
    """A post on the hostel board (api/board.py): what the hostel office tells every student
    in some hostels, or in all of them (all_hostels; no board_post_hostels rows then). Shown
    while active: not withdrawn and before expires_at. Deleted KEEP_BOARD_POSTS after it
    ended (jobs/expiry.py)."""

    __tablename__ = "board_posts"
    __table_args__ = (CheckConstraint("expires_at > created_at", name="expires_after_create"),)

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    author_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), index=True
    )
    # The author's role when they posted: the "From" label (never their name) is derived
    # from it, and it outlives the account.
    author_role: Mapped[UserRole] = mapped_column(str_enum(UserRole, "author_role"))
    category: Mapped[BoardCategory] = mapped_column(str_enum(BoardCategory, "board_category"))
    title: Mapped[str] = mapped_column(String(60))
    body: Mapped[str] = mapped_column(String(600))
    all_hostels: Mapped[bool] = mapped_column(server_default=text("false"))
    students: Mapped[int]  # the audience when it was sent (active, set-up students)
    devices: Mapped[int]  # phones the push was for when it was sent
    created_at: Mapped[datetime] = created_at()
    expires_at: Mapped[datetime]
    withdrawn_at: Mapped[datetime | None]
    withdrawn_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )


class BoardPostHostel(Base):
    """A hostel a board post is for. A deleted hostel takes its rows with it."""

    __tablename__ = "board_post_hostels"

    post_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("board_posts.id", ondelete="CASCADE"), primary_key=True
    )
    hostel_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("hostels.id", ondelete="CASCADE"), primary_key=True, index=True
    )


class BoardPostAudience(Base):
    """A student a board post was for when it was sent. Seen counts are over this group only,
    so a student who moves, is turned off or joins later never moves a post's count (owner,
    2026-11-26: a count over the group as it is now let staff tell whether one student
    opened a post). Goes with the post, or with the student's account."""

    __tablename__ = "board_post_audience"

    post_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("board_posts.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True
    )


class BoardPostSeen(Base):
    """A student opened the board with this post on screen. Only ever shown as a count (and
    in the student's own export); no time is kept, a count doesn't need one."""

    __tablename__ = "board_post_seen"

    post_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("board_posts.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True
    )


class ErrorReport(Base):
    """One group of the same error from the website or the app (services/error_reports.py).

    Everything here was scrubbed before it was stored (emails, phone and roll numbers, names
    of the signed-in person, coordinates, tokens, query strings). The sample fields (stack,
    route, version, platform, who) are the latest report's. Deleted 30 days after the error
    was last seen."""

    __tablename__ = "error_reports"
    __table_args__ = (
        hash_len_check("fingerprint"),
        CheckConstraint("count >= 1", name="count_positive"),
        Index("ix_error_reports_last_seen_at", "last_seen_at"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    # SHA-256 of the scrubbed message and top frame (numbers left out), the group's key.
    fingerprint: Mapped[bytes] = mapped_column(LargeBinary, unique=True)
    message: Mapped[str] = mapped_column(String(500))
    top_frame: Mapped[str | None] = mapped_column(String(500))
    stack: Mapped[str | None] = mapped_column(Text)
    route: Mapped[str | None] = mapped_column(String(300))
    platform: Mapped[str] = mapped_column(String(16))
    app_version: Mapped[str | None] = mapped_column(String(32))
    count: Mapped[int] = mapped_column(server_default=text("1"))
    # The latest report's account, when it came from a valid session; never shown or emailed.
    last_user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), index=True
    )
    first_seen_at: Mapped[datetime] = created_at()
    last_seen_at: Mapped[datetime] = mapped_column(server_default=func.now())


class RateLimitHit(Base):
    """One rate-limited attempt. key_hash = HMAC(pepper, scope:key); no readable personal data."""

    __tablename__ = "rate_limit_hits"
    __table_args__ = (
        hash_len_check("key_hash"),
        Index("ix_rate_limit_hits_lookup", "scope", "key_hash", "hit_at"),
        Index("ix_rate_limit_hits_hit_at", "hit_at"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    scope: Mapped[str] = mapped_column(String(32))
    key_hash: Mapped[bytes] = mapped_column(LargeBinary)
    hit_at: Mapped[datetime]


class PendingRegistration(Base):
    """A sign-up waiting for its email code. No user exists until the code is entered.

    Kept only while pending: deleted when the code is verified, and by the sweep once expired.
    Registering again with the same email replaces it, so an unverified sign-up can never
    lock an address. The password is stored only as its Argon2 hash; the 6-digit code only as
    HMAC(CODE_PEPPER, email:code), and it is useless after a few wrong attempts.

    attempts: wrong codes sent with this sign-up's own password after the address's open tries
    (counted per address in the rate limiter, not here) ran out; at verification.OWNER_TRIES
    the password tier refuses the code, though open tries given back by a new code still
    reach it. A new code sets it back to 0 (audit run-18: tries without the password don't
    count).

    password_replaced: this sign-up has held more than one password (someone registered the
    address again with a different one, before or after it expired). The code alone can't
    finish it then: verifying must send the password, so whoever reads the inbox can't end up
    with someone else's password (audit run-17). A new code keeps it, and so does registering
    again with the same password; only a sign-up that is gone starts fresh.
    """

    __tablename__ = "pending_registrations"
    __table_args__ = (
        CheckConstraint("email = lower(email)", name="email_lowercase"),
        hash_len_check("code_hash"),
        CheckConstraint("attempts >= 0", name="attempts_non_negative"),
        CheckConstraint("expires_at > created_at", name="expires_after_create"),
    )

    email: Mapped[str] = mapped_column(String(254), primary_key=True)
    name: Mapped[str] = mapped_column(String(100))
    roll_no: Mapped[str | None] = mapped_column(String(32))
    password_hash: Mapped[str] = mapped_column(Text)
    code_hash: Mapped[bytes] = mapped_column(LargeBinary)
    attempts: Mapped[int] = mapped_column(server_default=text("0"))
    password_replaced: Mapped[bool] = mapped_column(server_default=text("false"))
    expires_at: Mapped[datetime]
    created_at: Mapped[datetime] = created_at()


class LinkPurpose(enum.StrEnum):
    INVITE = "invite"  # an account an admin imported: the student sets their first password
    RESET = "reset"  # an admin reset the password: the student sets a new one
    # The student asked (forgot password): the password still works until the link is used.
    FORGOT = "forgot"


class AccountLink(Base):
    """A one-time "set your password" link: one live link per account, sent by an admin
    (invite, reset) or asked for by the student (forgot).

    Only HMAC(CODE_PEPPER, "link:" token) is stored. The link works once, expires (see
    account_links.TTL), and a newer link for the same account replaces it. Deleted when used
    and by the sweep once expired.
    """

    __tablename__ = "account_links"
    __table_args__ = (
        hash_len_check("token_hash"),
        CheckConstraint("expires_at > created_at", name="expires_after_create"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    purpose: Mapped[LinkPurpose] = mapped_column(str_enum(LinkPurpose, "link_purpose"))
    token_hash: Mapped[bytes] = mapped_column(LargeBinary, unique=True)
    expires_at: Mapped[datetime] = mapped_column(index=True)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    sent_at: Mapped[datetime | None]  # None until the email went out (imports send later)
    created_at: Mapped[datetime] = created_at()


class RefreshToken(Base):
    __tablename__ = "refresh_tokens"
    __table_args__ = (hash_len_check("token_hash"),)

    id: Mapped[uuid.UUID] = uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    token_hash: Mapped[bytes] = mapped_column(LargeBinary, unique=True)
    family_id: Mapped[uuid.UUID] = mapped_column(index=True)
    expires_at: Mapped[datetime]
    revoked_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = created_at()
    # The signed-in device a family belongs to, carried along every rotation: a short label
    # ("Chrome on Windows", "Lumiback app on Android"; never the raw user agent) and when that
    # sign-in happened. Null for tokens issued before 2026-11-07.
    device: Mapped[str | None] = mapped_column(String(80))
    signed_in_at: Mapped[datetime | None]


class Contact(Base):
    """owner_id invites an email; once that user accepts, owner may choose them as a viewer.

    Invitations are keyed by email, not user, so an invite looks identical whether or not the
    account exists (no account enumeration). contact_user_id is set only on acceptance.
    Only the owner can create a contact; nobody can add themselves to someone else's list.
    """

    __tablename__ = "contacts"
    __table_args__ = (
        UniqueConstraint("owner_id", "contact_email"),
        UniqueConstraint("owner_id", "contact_user_id"),
        CheckConstraint("owner_id <> contact_user_id", name="not_self"),
        CheckConstraint("contact_email = lower(contact_email)", name="email_lowercase"),
        CheckConstraint(
            "(status = 'accepted') = (accepted_at IS NOT NULL)", name="accepted_at_matches_status"
        ),
        CheckConstraint(
            "(status = 'accepted') = (contact_user_id IS NOT NULL)", name="accepted_has_user"
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    owner_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    contact_email: Mapped[str] = mapped_column(String(254), index=True)
    contact_user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    status: Mapped[ContactStatus] = mapped_column(
        str_enum(ContactStatus, "contact_status"), server_default=ContactStatus.PENDING.value
    )
    created_at: Mapped[datetime] = created_at()
    accepted_at: Mapped[datetime | None]


class ShareSession(Base):
    __tablename__ = "share_sessions"
    __table_args__ = (
        CheckConstraint("ends_at > created_at", name="ends_after_start"),
        CheckConstraint("(status = 'active') = (ended_at IS NULL)", name="ended_at_matches_status"),
        Index("ix_share_sessions_sharer_status", "sharer_id", "status"),
        # Expiry sweep only scans live sessions.
        Index(
            "ix_share_sessions_active_ends_at",
            "ends_at",
            postgresql_where=text("status = 'active'"),
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    sharer_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    source: Mapped[ShareSource] = mapped_column(str_enum(ShareSource, "share_source"))
    ends_when: Mapped[EndsWhen] = mapped_column(str_enum(EndsWhen, "ends_when"))
    ends_at: Mapped[datetime]
    status: Mapped[SessionStatus] = mapped_column(
        str_enum(SessionStatus, "session_status"), server_default=SessionStatus.ACTIVE.value
    )
    ended_reason: Mapped[str | None] = mapped_column(String(32))
    created_at: Mapped[datetime] = created_at()
    ended_at: Mapped[datetime | None]
    # Last check-in from the sharer's device (server time); tab-live ends when it goes quiet.
    sharer_seen_at: Mapped[datetime | None]
    # When the sharer's tab said it was closing (server time); cleared if it stayed. A tab-live
    # share ends a short grace after this (services/leaving.py).
    leaving_at: Mapped[datetime | None]


class ShareViewer(Base):
    """A registered user OR a code-holding guest. Never both, never neither."""

    __tablename__ = "share_viewers"
    __table_args__ = (
        CheckConstraint(
            "(viewer_user_id IS NULL) <> (guest_token_hash IS NULL)", name="exactly_one_identity"
        ),
        CheckConstraint(
            "guest_token_hash IS NULL OR guest_label IS NOT NULL", name="guest_has_label"
        ),
        CheckConstraint(
            "status <> 'granted' OR granted_at IS NOT NULL", name="granted_has_timestamp"
        ),
        CheckConstraint(
            "status <> 'revoked' OR revoked_at IS NOT NULL", name="revoked_has_timestamp"
        ),
        hash_len_check("guest_token_hash"),
        UniqueConstraint("session_id", "viewer_user_id"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    session_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("share_sessions.id", ondelete="CASCADE")
    )
    viewer_user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    guest_label: Mapped[str | None] = mapped_column(String(40))
    guest_token_hash: Mapped[bytes | None] = mapped_column(LargeBinary, unique=True)
    # The safe-return emergency contact (set only by the server, at check-out): the mark the
    # student sees, since a code guest can make their label look like the contact's.
    is_contact: Mapped[bool] = mapped_column(server_default=text("false"))
    status: Mapped[ViewerStatus] = mapped_column(
        str_enum(ViewerStatus, "viewer_status"), server_default=ViewerStatus.PENDING.value
    )
    requested_at: Mapped[datetime] = created_at()
    granted_at: Mapped[datetime | None]
    revoked_at: Mapped[datetime | None]


class Location(Base):
    """Latest positions only, deleted when the session ends: at most two rows per session, the
    latest real fix and the latest fix Android flagged as coming from a mock-location app. While
    a mock app runs, the phone has no real fix to give, so viewers see the last real one beside
    the fake one instead of a lie on its own."""

    __tablename__ = "locations"
    __table_args__ = (
        CheckConstraint("lat BETWEEN -90 AND 90", name="lat_range"),
        CheckConstraint("lng BETWEEN -180 AND 180", name="lng_range"),
        CheckConstraint("accuracy_m >= 0", name="accuracy_non_negative"),
    )

    session_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("share_sessions.id", ondelete="CASCADE"), primary_key=True
    )
    mocked: Mapped[bool] = mapped_column(primary_key=True, server_default=text("false"))
    lat: Mapped[float] = mapped_column(Float)
    lng: Mapped[float] = mapped_column(Float)
    accuracy_m: Mapped[float] = mapped_column(Float)
    recorded_at: Mapped[datetime]  # the device's own clock, shown to viewers
    # The server's clock when it last stored a fix here: what "stale" is measured from, so a
    # phone whose clock is wrong is not shown as paused (services/locations.py).
    received_at: Mapped[datetime] = mapped_column(server_default=func.now())


class AccessLog(Base):
    __tablename__ = "access_log"
    __table_args__ = (
        Index("ix_access_log_session_viewed", "session_id", "viewed_at"),
        Index("ix_access_log_viewed_at", "viewed_at"),  # the sweep deletes old rows by age
        CheckConstraint("viewer_id IS NOT NULL OR channel = 'admin'", name="who_viewed"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    session_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("share_sessions.id", ondelete="CASCADE")
    )
    viewer_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("share_viewers.id", ondelete="CASCADE")
    )
    # Set for admin reads (escalations); viewer_id is set for everyone else.
    admin_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    channel: Mapped[AccessChannel] = mapped_column(str_enum(AccessChannel, "access_channel"))
    viewed_at: Mapped[datetime] = created_at()


class IdempotentRequest(Base):
    """The first answer to a post that notifies every student (a board post, an office notice),
    by the sender's Idempotency-Key (services/idempotency.py): a retry after a lost answer gets
    it back instead of posting and pushing twice. Holds ids and counts only, never the text:
    request_hash is a SHA-256 of the body, so a key reused with other content is refused.
    Deleted a day after (jobs/expiry.py)."""

    __tablename__ = "idempotent_requests"
    __table_args__ = (
        UniqueConstraint("user_id", "route", "key"),  # also the user_id index
        Index("ix_idempotent_requests_created_at", "created_at"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    route: Mapped[str] = mapped_column(String(40))
    key: Mapped[uuid.UUID]
    request_hash: Mapped[str] = mapped_column(String(64))
    response: Mapped[dict] = mapped_column(JSONB)
    created_at: Mapped[datetime] = created_at()


class ShareCode(Base):
    """Single-use join code for a session. Only the HMAC of the code is stored."""

    __tablename__ = "share_codes"
    __table_args__ = (
        hash_len_check("code_hash"),
        CheckConstraint("expires_at > created_at", name="expires_after_create"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    session_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("share_sessions.id", ondelete="CASCADE"), index=True
    )
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    code_hash: Mapped[bytes] = mapped_column(LargeBinary, unique=True)
    expires_at: Mapped[datetime]
    used_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = created_at()
