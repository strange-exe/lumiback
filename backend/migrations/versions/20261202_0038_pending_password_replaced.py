"""Whether a pending sign-up has held more than one password (audit run-17).

Registering an address again replaces its pending sign-up, password included, so nobody can
lock an address they don't own. A sign-up that was registered again with a different password
can't be finished on the code alone: verifying must send the password the account gets.
Sign-ups waiting at the upgrade held one password as far as anyone knows, so false (they
expire within 15 minutes).

Revision ID: 0038
Revises: 0037
Create Date: 2026-12-02 12:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0038"
down_revision: str | Sequence[str] | None = "0037"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "pending_registrations",
        sa.Column(
            "password_replaced", sa.Boolean(), server_default=sa.text("false"), nullable=False
        ),
    )


def downgrade() -> None:
    op.drop_column("pending_registrations", "password_replaced")
