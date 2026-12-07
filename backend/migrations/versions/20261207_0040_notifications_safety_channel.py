"""push_tokens.safety and push_tokens.draws_checks (notifications group, 2026-12-07)

safety: the app created the "Safety alerts" Android channel, so late checks, escalations, Help
and call requests and recalls go there instead of "Return reminders" (which a warden could turn
off thinking it was a student's thing). draws_checks: the app draws the late check itself, with
On my way and I'm safe buttons. Every phone registered so far runs an app without either, so
both are false until it registers again.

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
    for name in ("safety", "draws_checks"):
        op.add_column(
            "push_tokens",
            sa.Column(name, sa.Boolean(), server_default=sa.text("false"), nullable=False),
        )


def downgrade() -> None:
    op.drop_column("push_tokens", "draws_checks")
    op.drop_column("push_tokens", "safety")
