"""locations.received_at: when the server last took a fix, for "Paused"

A fix was called stale by comparing the phone's own timestamp (recorded_at) with the server's
clock, so a sharer whose phone ran more than a minute slow looked paused to every viewer while
sharing live. Staleness asks when the server last heard from the device, so that time is now
stored beside the device's claim.

Rows that exist get the time of this migration: they read as fresh for up to a minute, then
the next fix sets the real time. The table holds at most two rows per live share.

Order of deploy. Upgrade first, then the code that reads the column: the start command does
that (render.yaml). Code from before this revision keeps working on the upgraded table (the
column has a default and that code never names it), so the code can be rolled back alone.
Downgrade only after the code is rolled back: the newer code reads the column on every fix.

Revision ID: 0046
Revises: 0045
Create Date: 2026-12-31 12:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0046"
down_revision: str | Sequence[str] | None = "0045"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "locations",
        sa.Column(
            "received_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    )


def downgrade() -> None:
    op.drop_column("locations", "received_at")
