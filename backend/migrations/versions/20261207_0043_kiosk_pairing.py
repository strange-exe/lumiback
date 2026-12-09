"""kiosk_pairings: one-time codes that pair a gate's tablet without an admin session on it

Setting up a gate tablet meant signing an admin in on it or sending the kiosk link through a
messenger. An admin now makes a short code on Admin, Gates and it is typed on the tablet's
/kiosk page. One live code per gate, kept only as HMAC(CODE_PEPPER, code), single use, minutes
long, deleted when used and by the sweep once expired.

Revision ID: 0043
Revises: 0040
Create Date: 2026-12-07 12:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0043"
down_revision: str | Sequence[str] | None = "0040"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "kiosk_pairings",
        sa.Column("gate_id", sa.Uuid(), nullable=False),
        sa.Column("code_hash", sa.LargeBinary(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "octet_length(code_hash) = 32", name=op.f("ck_kiosk_pairings_code_hash_len")
        ),
        sa.CheckConstraint(
            "expires_at > created_at", name=op.f("ck_kiosk_pairings_expires_after_create")
        ),
        sa.ForeignKeyConstraint(
            ["gate_id"],
            ["gates.id"],
            name=op.f("fk_kiosk_pairings_gate_id_gates"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["users.id"],
            name=op.f("fk_kiosk_pairings_created_by_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("gate_id", name=op.f("pk_kiosk_pairings")),
        sa.UniqueConstraint("code_hash", name=op.f("uq_kiosk_pairings_code_hash")),
    )
    op.create_index(op.f("ix_kiosk_pairings_created_by"), "kiosk_pairings", ["created_by"])
    op.create_index(op.f("ix_kiosk_pairings_expires_at"), "kiosk_pairings", ["expires_at"])
    op.execute("ALTER TABLE kiosk_pairings ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_index(op.f("ix_kiosk_pairings_expires_at"), table_name="kiosk_pairings")
    op.drop_index(op.f("ix_kiosk_pairings_created_by"), table_name="kiosk_pairings")
    op.drop_table("kiosk_pairings")
