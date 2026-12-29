"""The SQL the register tests use for "just due, still today": it must stay on today's IST date
across midnight IST, when CI runs cross it (tests/helpers.py JUST_DUE_TODAY_SQL)."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import text

from app.services.rules import IST
from tests.helpers import JUST_DUE_TODAY_SQL


def due_at(db, now: datetime, sql: str) -> datetime:
    """The expression's value with Postgres' now() fixed at `now`."""
    stamp = f"'{now.isoformat()}'::timestamptz"
    return db.execute(text(f"SELECT {sql.replace('now()', stamp)}")).scalar_one()


@pytest.mark.parametrize(
    "ist_clock",
    [(0, 0, 30), (0, 2, 0), (0, 4, 59), (0, 5, 1), (12, 0, 0), (23, 59, 59)],
)
def test_just_due_is_past_and_on_todays_ist_date(db, ist_clock):
    h, m, s = ist_clock
    now = datetime(2026, 12, 30, h, m, s, tzinfo=IST).astimezone(UTC)
    midnight = datetime(2026, 12, 30, tzinfo=IST)
    due = due_at(db, now, JUST_DUE_TODAY_SQL)
    assert midnight <= due < now
    assert now - due <= timedelta(minutes=5)


def test_five_minutes_ago_alone_falls_on_yesterday_just_after_midnight(db):
    """Why the helper exists: the tests' old expression, two minutes after midnight IST."""
    now = datetime(2026, 12, 30, 0, 2, tzinfo=IST).astimezone(UTC)
    due = due_at(db, now, "now() - interval '5 minutes'")
    assert due < datetime(2026, 12, 30, tzinfo=IST)
