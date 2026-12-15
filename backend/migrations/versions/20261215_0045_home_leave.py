"""home_leaves: multi-day home leave, booked by the student and decided by the hostel office

A booking lives in home_leaves until it starts; then an ordinary outing is opened with
outings.home_leave_id set, so the late alert, escalation and return work as for any outing.
One open leave per student and one start per leave are enforced by partial unique indexes.
campus_settings.leave_enabled ships off (owner, 2026-12-01: off until the campus's leave rules
are in).

Revision ID: 0045
Revises: 0044
Create Date: 2026-12-15 12:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0045"
down_revision: str | Sequence[str] | None = "0044"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

STATUSES = ("pending", "approved", "declined", "cancelled", "expired")


def _when(name: str) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=True)


def _by(name: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        [name], ["users.id"], name=op.f(f"fk_home_leaves_{name}_users"), ondelete="SET NULL"
    )


def upgrade() -> None:
    op.add_column(
        "campus_settings",
        sa.Column("leave_enabled", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )

    op.create_table(
        "home_leaves",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("student_id", sa.Uuid(), nullable=True),
        sa.Column("hostel_id", sa.Uuid(), nullable=True),
        sa.Column("start_day", sa.Date(), nullable=False),
        sa.Column("end_day", sa.Date(), nullable=False),
        sa.Column("destination", sa.String(length=100), nullable=False),
        sa.Column("reason", sa.String(length=200), nullable=True),
        sa.Column("parent_knows_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "status",
            sa.Enum(
                *STATUSES,
                name="home_leave_status",
                native_enum=False,
                create_constraint=True,
                length=16,
            ),
            server_default="pending",
            nullable=False,
        ),
        sa.Column("decided_by", sa.Uuid(), nullable=True),
        _when("decided_at"),
        sa.Column("note", sa.String(length=200), nullable=True),
        sa.Column("called_parent", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("original_end_day", sa.Date(), nullable=True),
        sa.Column("end_changed_by", sa.Uuid(), nullable=True),
        _when("end_changed_at"),
        _when("reminded_at"),
        _when("backup_notified_at"),
        _when("due_reminded_at"),
        _when("closed_at"),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "end_day > start_day AND end_day - start_day <= 15",
            name=op.f("ck_home_leaves_nights_range"),
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'approved') OR closed_at IS NOT NULL",
            name=op.f("ck_home_leaves_closed_when_final"),
        ),
        sa.CheckConstraint(
            "status <> 'approved' OR decided_at IS NOT NULL",
            name=op.f("ck_home_leaves_approved_has_decider"),
        ),
        sa.ForeignKeyConstraint(
            ["student_id"],
            ["users.id"],
            name=op.f("fk_home_leaves_student_id_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["hostel_id"],
            ["hostels.id"],
            name=op.f("fk_home_leaves_hostel_id_hostels"),
            ondelete="SET NULL",
        ),
        _by("decided_by"),
        _by("end_changed_by"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_home_leaves")),
    )
    op.create_index(
        "uq_home_leaves_one_open_per_student",
        "home_leaves",
        ["student_id"],
        unique=True,
        postgresql_where=sa.text("closed_at IS NULL"),
    )
    op.create_index("ix_home_leaves_status_created", "home_leaves", ["status", "created_at"])
    op.create_index("ix_home_leaves_hostel_start", "home_leaves", ["hostel_id", "start_day"])
    op.create_index("ix_home_leaves_student_created", "home_leaves", ["student_id", "created_at"])
    op.create_index(
        "ix_home_leaves_closed_at",
        "home_leaves",
        ["closed_at"],
        postgresql_where=sa.text("closed_at IS NOT NULL"),
    )
    op.execute("ALTER TABLE home_leaves ENABLE ROW LEVEL SECURITY")

    op.add_column("outings", sa.Column("home_leave_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_outings_home_leave_id_home_leaves"),
        "outings",
        "home_leaves",
        ["home_leave_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(
        "uq_outings_home_leave_id",
        "outings",
        ["home_leave_id"],
        unique=True,
        postgresql_where=sa.text("home_leave_id IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index("uq_outings_home_leave_id", table_name="outings")
    op.drop_constraint(op.f("fk_outings_home_leave_id_home_leaves"), "outings", type_="foreignkey")
    op.drop_column("outings", "home_leave_id")
    op.drop_index("ix_home_leaves_closed_at", table_name="home_leaves")
    op.drop_index("ix_home_leaves_student_created", table_name="home_leaves")
    op.drop_index("ix_home_leaves_hostel_start", table_name="home_leaves")
    op.drop_index("ix_home_leaves_status_created", table_name="home_leaves")
    op.drop_index("uq_home_leaves_one_open_per_student", table_name="home_leaves")
    op.drop_table("home_leaves")
    op.drop_column("campus_settings", "leave_enabled")
