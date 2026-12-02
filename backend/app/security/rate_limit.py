"""Sliding-window rate limiter shared by every API instance (stored in Postgres).

Each attempt is one row. A transaction-scoped advisory lock per (scope, key) makes
"count, then record" atomic, so concurrent requests cannot slip past the limit. hit_distinct
counts across every key in its scope (how many keys, and optionally how many hits in all), so it
takes one advisory lock for the whole scope instead: give each value it limits (one IP's
sign-in failures, say) a scope of its own with scope_for, and only that value's requests wait
on each other. Sign-in uses it per IP: at most 50 accounts with a wrong password and 100 wrong
passwords in all per 15 minutes (app/api/auth.py, LOGIN_ACCOUNTS_PER_IP and
LOGIN_FAILURES_PER_IP), and a right password resets its account's key, giving back that key's
place and every hit it had. Sign-up uses it per IP for "already registered" answers (at most 20
addresses an hour, TAKEN_PER_IP): each address is counted before its lookup and given back
with undo if it has no account, and check_distinct refuses every address alike early once full.
Keys (emails, IP addresses, ids) are stored only as HMAC(pepper, scope:key), and a scope made
for one value (scope_for) carries only an HMAC tag of it: the table never holds personal data
in readable form.
"""

import hashlib
import hmac
import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models import RateLimitHit

KEEP_HITS = timedelta(days=1)  # longer than any window in use
SCOPE_WIDTH = 32  # RateLimitHit.scope is String(32)


@dataclass(frozen=True)
class Limit:
    max_hits: int
    window_seconds: float


class RateLimited(Exception):
    """retry_after: seconds until a try may pass. scope: the limit that refused it (from check,
    hit and hit_all), for a caller whose limits mean different things to the person asking."""

    def __init__(self, retry_after: int, scope: str | None = None) -> None:
        super().__init__(f"retry after {retry_after}s")
        self.retry_after = retry_after
        self.scope = scope


def _utcnow() -> datetime:
    return datetime.now(UTC)


class RateLimiter:
    def __init__(
        self,
        sessionmaker: async_sessionmaker[AsyncSession],
        pepper: str,
        clock: Callable[[], datetime] = _utcnow,
    ) -> None:
        self._sessionmaker = sessionmaker
        self._pepper = pepper.encode()
        self._clock = clock

    def _key_hash(self, scope: str, key: str) -> bytes:
        return hmac.new(self._pepper, f"{scope}:{key}".encode(), hashlib.sha256).digest()

    @staticmethod
    def _lock_id(key_hash: bytes) -> int:
        return int.from_bytes(key_hash[:8], "big", signed=True)

    def scope_for(self, prefix: str, value: str) -> str:
        """A scope of its own for one value (an IP address, say), for hit_distinct: the value is
        stored only as HMAC(pepper, prefix:value), cut to fill the scope column (32 chars)."""
        room = SCOPE_WIDTH - len(prefix) - 1
        assert room >= 16, "prefix too long to leave a safe tag"
        tag = hmac.new(self._pepper, f"{prefix}:{value}".encode(), hashlib.sha256).hexdigest()
        return f"{prefix}:{tag[:room]}"

    async def _over_limit(
        self, session: AsyncSession, scope: str, key_hash: bytes, limit: Limit, now: datetime
    ) -> int | None:
        """Seconds until the next hit is allowed, or None if under the limit."""
        since = now - timedelta(seconds=limit.window_seconds)
        count, oldest = (
            await session.execute(
                select(func.count(), func.min(RateLimitHit.hit_at)).where(
                    RateLimitHit.scope == scope,
                    RateLimitHit.key_hash == key_hash,
                    RateLimitHit.hit_at > since,
                )
            )
        ).one()
        if count < limit.max_hits:
            return None
        retry = (oldest - since).total_seconds()
        return max(1, math.ceil(retry))

    @staticmethod
    async def _over_total(
        session: AsyncSession, scope: str, limit: Limit, now: datetime
    ) -> int | None:
        """Like _over_limit, over every key in the scope."""
        since = now - timedelta(seconds=limit.window_seconds)
        count, oldest = (
            await session.execute(
                select(func.count(), func.min(RateLimitHit.hit_at)).where(
                    RateLimitHit.scope == scope, RateLimitHit.hit_at > since
                )
            )
        ).one()
        if count < limit.max_hits:
            return None
        return max(1, math.ceil((oldest - since).total_seconds()))

    @staticmethod
    async def _over_distinct(
        session: AsyncSession, scope: str, key_hash: bytes, limit: Limit, now: datetime
    ) -> int | None:
        """Seconds until a hit on this key may be recorded, or None if it may now: a key
        already counted always may; a new one only while fewer than limit.max_hits keys are."""
        since = now - timedelta(seconds=limit.window_seconds)
        in_window = (RateLimitHit.scope == scope, RateLimitHit.hit_at > since)
        counted = await session.scalar(
            select(func.count()).where(*in_window, RateLimitHit.key_hash == key_hash)
        )
        if counted:
            return None
        # Each key stays counted until its newest hit leaves the window.
        newest = (
            await session.scalars(
                select(func.max(RateLimitHit.hit_at))
                .where(*in_window)
                .group_by(RateLimitHit.key_hash)
            )
        ).all()
        if len(newest) < limit.max_hits:
            return None
        return max(1, math.ceil((min(newest) - since).total_seconds()))

    async def check(self, scope: str, key: str, limit: Limit) -> None:
        """Raise RateLimited if the key is already at its limit (does not record a hit)."""
        async with self._sessionmaker() as session:
            retry = await self._over_limit(
                session, scope, self._key_hash(scope, key), limit, self._clock()
            )
        if retry is not None:
            raise RateLimited(retry, scope)

    async def check_distinct(self, scope: str, key: str, limit: Limit) -> None:
        """Raise RateLimited if hit_distinct(scope, key, limit) would be refused now (records
        nothing, takes no lock: for refusing early what hit_distinct will count later)."""
        async with self._sessionmaker() as session:
            retry = await self._over_distinct(
                session, scope, self._key_hash(scope, key), limit, self._clock()
            )
        if retry is not None:
            raise RateLimited(retry, scope)

    async def hit(self, scope: str, key: str, limit: Limit) -> None:
        """Atomically check, then record one hit."""
        await self.hit_all([(scope, key, limit)])

    async def hit_all(self, hits: Sequence[tuple[str, str, Limit]]) -> list[int]:
        """Atomically check every (scope, key, limit), then record one hit on each: either all
        are under their limit and all are counted, or RateLimited is raised and none is.
        Returns the recorded hits' ids (for undo)."""
        keyed = [(scope, self._key_hash(scope, key), limit) for scope, key, limit in hits]
        async with self._sessionmaker() as session:
            # Always in the same order, so two callers locking overlapping keys can't deadlock.
            for lock_id in sorted({self._lock_id(h) for _, h, _ in keyed}):
                await session.execute(text("SELECT pg_advisory_xact_lock(:id)"), {"id": lock_id})
            now = self._clock()
            for scope, key_hash, limit in keyed:
                retry = await self._over_limit(session, scope, key_hash, limit, now)
                if retry is not None:
                    await session.rollback()  # releases the locks
                    raise RateLimited(retry, scope)
            recorded = [
                RateLimitHit(scope=scope, key_hash=key_hash, hit_at=now)
                for scope, key_hash, _ in keyed
            ]
            session.add_all(recorded)
            await session.flush()  # assigns the ids (read now: commit expires the objects)
            ids = [hit.id for hit in recorded]
            await session.commit()
        return ids

    async def hit_distinct(
        self, scope: str, key: str, limit: Limit, total: Limit | None = None
    ) -> list[int]:
        """Atomically record one hit for key, where limit.max_hits bounds how many different
        keys may have hits in the window under this scope, not how many hits. Another hit on a
        key already counted is recorded (whatever bounds that key is a limit of its own) unless
        total is given: then total.max_hits also bounds every hit in the scope, on any key.
        reset(scope, key) gives the key's place back, with all its hits. Returns the recorded
        hit's id (for undo)."""
        key_hash = self._key_hash(scope, key)
        async with self._sessionmaker() as session:
            # One lock for the whole scope: counting keys, then adding one, must not interleave.
            scope_lock = self._lock_id(self._key_hash(scope, ""))
            await session.execute(text("SELECT pg_advisory_xact_lock(:id)"), {"id": scope_lock})
            now = self._clock()
            if total is not None:
                retry = await self._over_total(session, scope, total, now)
                if retry is not None:
                    await session.rollback()  # releases the lock
                    raise RateLimited(retry)
            retry = await self._over_distinct(session, scope, key_hash, limit, now)
            if retry is not None:
                await session.rollback()  # releases the lock
                raise RateLimited(retry)
            hit = RateLimitHit(scope=scope, key_hash=key_hash, hit_at=now)
            session.add(hit)
            await session.flush()  # assigns the id (read now: commit expires the object)
            hit_id = hit.id
            await session.commit()
        return [hit_id]

    async def undo(self, hit_ids: Sequence[int]) -> None:
        """Remove exactly these recorded hits (from hit_all): the attempt they counted didn't
        happen. Removing hits only ever lowers a count, so it can't let a burst past a limit."""
        if not hit_ids:
            return
        async with self._sessionmaker() as session:
            await session.execute(delete(RateLimitHit).where(RateLimitHit.id.in_(hit_ids)))
            await session.commit()

    async def record(self, scope: str, key: str) -> None:
        """Record a failure unconditionally (pair with check() before the attempt)."""
        async with self._sessionmaker() as session:
            session.add(
                RateLimitHit(scope=scope, key_hash=self._key_hash(scope, key), hit_at=self._clock())
            )
            await session.commit()

    async def reset(self, scope: str, key: str) -> None:
        async with self._sessionmaker() as session:
            await session.execute(
                delete(RateLimitHit).where(
                    RateLimitHit.scope == scope,
                    RateLimitHit.key_hash == self._key_hash(scope, key),
                )
            )
            await session.commit()


async def delete_old_hits(session: AsyncSession, now: datetime) -> int:
    result = await session.execute(
        delete(RateLimitHit).where(RateLimitHit.hit_at < now - KEEP_HITS)
    )
    return result.rowcount
