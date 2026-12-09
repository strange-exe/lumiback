"""Drop password_resets: forgot password sends a one-time link since 0039

No server writes or reads reset codes since the link went live (cefff1a, 2026-12-05), so the
table is dropped (owner, 2026-12-07: "go with 3"). Rows still in it were unused codes that
stopped working when /auth/reset-password became a 410. The downgrade recreates it empty.

Revision ID: 0040
Revises: 0039
Create Date: 2026-12-07 12:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0040"
down_revision: str | Sequence[str] | None = "0039"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_table("password_resets")


def downgrade() -> None:
    # The same table as 0012 made it.
    op.create_table(
        "password_resets",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("code_hash", sa.LargeBinary(), nullable=False),
        sa.Column("attempts", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "octet_length(code_hash) = 32", name=op.f("ck_password_resets_code_hash_len")
        ),
        sa.CheckConstraint("attempts >= 0", name=op.f("ck_password_resets_attempts_non_negative")),
        sa.CheckConstraint(
            "expires_at > created_at", name=op.f("ck_password_resets_expires_after_create")
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_password_resets_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("user_id", name=op.f("pk_password_resets")),
    )
    op.execute("ALTER TABLE password_resets ENABLE ROW LEVEL SECURITY")
