"""Async database engine and per-request sessions.

Windows note: psycopg's async mode cannot run on the default ProactorEventLoop. Run the dev
server with `--loop asyncio:SelectorEventLoop`. Linux (production) is unaffected.
"""

from collections.abc import AsyncIterator
from typing import Any

from fastapi import Request
from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

# Small pools: the Supabase session pooler caps client connections per project. Requests (and
# the sweep) get up to 8; the rate limiter has its own 2, so the API still opens at most 10.
#
# Why the limiter has its own pool: a request's session holds its connection (it read the
# signed-in user) while the limiter counts a hit in a transaction of its own. Drawn from the
# same pool, a full pool would leave every such request holding one connection and waiting for
# a second that only another waiting request could free, until all timed out (hold-and-wait).
# The limiter's work never waits on the request pool and is one short transaction, so a
# request waiting for a limiter connection waits only for another hit to finish.
REQUEST_POOL = {"pool_size": 5, "max_overflow": 3}
LIMITER_POOL = {"pool_size": 2, "max_overflow": 0}

# With 10 connections in all, a few hung queries or forgotten transactions would stop
# sign-in and the sweep. So each connection, when opened: no statement runs longer than
# STATEMENT_TIMEOUT (long reports ask for more, `allow_long_queries`), and a transaction left
# idle longer than IDLE_TRANSACTION_TIMEOUT is ended by the server. The idle limit is above
# the longest outside call a request may make while its transaction is open (a push send
# is ~33 s at worst, push.py). Set with SET, not startup options, which a pooler in front
# may not pass on.
STATEMENT_TIMEOUT = "15s"
IDLE_TRANSACTION_TIMEOUT = "60s"
LONG_STATEMENT_TIMEOUT = "60s"


def _set_timeouts(dbapi_connection: Any, _record: Any) -> None:
    cursor = dbapi_connection.cursor()
    cursor.execute(f"SET statement_timeout = '{STATEMENT_TIMEOUT}'")
    cursor.execute(f"SET idle_in_transaction_session_timeout = '{IDLE_TRANSACTION_TIMEOUT}'")
    cursor.close()
    # Outside autocommit the SETs opened a transaction: the pool rolls a connection back when
    # it is returned, which would undo them.
    dbapi_connection.commit()


def make_engine(url: str, *, pool_size: int, max_overflow: int) -> AsyncEngine:
    engine = create_async_engine(
        url, pool_size=pool_size, max_overflow=max_overflow, pool_pre_ping=True
    )
    event.listen(engine.sync_engine, "connect", _set_timeouts)
    return engine


async def allow_long_queries(session: AsyncSession) -> None:
    """LONG_STATEMENT_TIMEOUT for the rest of this session's transaction only (exports and
    reports over a long range)."""
    await session.execute(text(f"SET LOCAL statement_timeout = '{LONG_STATEMENT_TIMEOUT}'"))


def make_sessionmaker(engine: AsyncEngine) -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(engine, expire_on_commit=False)


async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    async with request.app.state.sessionmaker() as session:
        yield session
