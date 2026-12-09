"""users.email_changed_at: when the office last changed the address

Review of the email-change notice: email_verified_at belongs to the account, not to its
current address, so after the office changed a confirmed account's address (and mistyped
it), correcting the typo told the stranger's inbox about the student. With this, only an
address confirmed since the last change is told. Existing rows stay NULL (no change known).

Revision ID: 0044
Revises: 0040
Create Date: 2026-12-10 12:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0044"
down_revision: str | Sequence[str] | None = "0040"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("users", sa.Column("email_changed_at", sa.DateTime(timezone=True)))


def downgrade() -> None:
    op.drop_column("users", "email_changed_at")
