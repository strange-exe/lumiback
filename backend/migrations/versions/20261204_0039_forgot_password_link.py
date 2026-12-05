"""account_links.purpose gains 'forgot': forgot password sends a one-time link, not a code

Audit run-19: anyone who knew an address could use up its reset code's tries. A link's token
can't be guessed, so it needs no try count (owner, 2026-12-04: "go ahead with the reset link").

Revision ID: 0039
Revises: 0038
Create Date: 2026-12-04 12:00:00
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0039"
down_revision: str | Sequence[str] | None = "0038"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

NAME = "ck_account_links_link_purpose"


def upgrade() -> None:
    op.drop_constraint(op.f(NAME), "account_links", type_="check")
    op.create_check_constraint(
        op.f(NAME), "account_links", "purpose IN ('invite', 'reset', 'forgot')"
    )


def downgrade() -> None:
    op.execute("DELETE FROM account_links WHERE purpose = 'forgot'")
    op.drop_constraint(op.f(NAME), "account_links", type_="check")
    op.create_check_constraint(op.f(NAME), "account_links", "purpose IN ('invite', 'reset')")
