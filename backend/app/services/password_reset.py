"""Changing a password while signed in, and the sweep of old reset codes.

Forgot password no longer lives here: since 2026-12-04 it emails a one-time link
(account_links, purpose FORGOT) instead of a 6-digit code (audit run-19: anyone who knew an
address could use up its code's tries). The password_resets table gets no new rows; the
sweep empties it until a later migration drops it.
"""

import uuid
from datetime import datetime

from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AccountLink, PasswordReset, User
from app.security.breached import BREACHED, BreachChecker
from app.security.passwords import hash_password_async, password_problem, verify_password_async
from app.services.refresh_tokens import is_live, lock_user, sign_out_all_but


class WeakPassword(Exception):
    def __init__(self, problem: str) -> None:
        super().__init__(problem)
        self.problem = problem


class WrongPassword(Exception):
    """The current password given to change it isn't right (or stopped being right while the
    change was being checked: a reset or another change got there first)."""


class SignedOut(Exception):
    """The sign-in asking for the change was signed out while it was being checked."""


async def change(
    session: AsyncSession,
    user: User,
    current_password: str,
    new_password: str,
    breaches: BreachChecker,
    keep: uuid.UUID | None,
) -> int:
    """A signed-in person changes their password, knowing the current one. Every other device
    is signed out (a lost phone stops here), and this one (`keep`) stays signed in; with no
    `keep` (a sign-in from before devices had ids) every device is. Any set-password link
    still out (an admin's, or one asked for with Forgot password) stops working. Returns how
    many devices were signed out. Commits.

    Argon2 runs off the event loop and no transaction is open across the breached-password
    lookup (a network call); under the user lock, the password and the sign-in are checked
    again, so a reset that lands meanwhile wins."""
    checked = user.password_hash
    await session.commit()  # nothing to save yet; no transaction held across what follows
    if not await verify_password_async(checked, current_password):
        raise WrongPassword
    problem = password_problem(new_password, email=user.email, name=user.name)
    if problem is None and new_password == current_password:
        problem = "must be different from your current one"
    if problem is None and await breaches.is_breached(new_password):
        problem = BREACHED
    if problem:
        raise WeakPassword(problem)
    new_hash = await hash_password_async(new_password)  # before taking any lock

    await lock_user(session, user.id)
    fresh = await session.get(User, user.id, populate_existing=True)
    if fresh is None or fresh.password_hash != checked:
        await session.rollback()
        raise WrongPassword
    if keep is not None and not await is_live(session, user.id, keep):
        await session.rollback()
        raise SignedOut
    user = fresh
    signed_out = await sign_out_all_but(session, user.id, keep)
    user.password_hash = new_hash
    await session.execute(delete(PasswordReset).where(PasswordReset.user_id == user.id))
    await session.execute(delete(AccountLink).where(AccountLink.user_id == user.id))
    await session.commit()
    return signed_out


async def delete_expired(session: AsyncSession, now: datetime) -> int:
    result = await session.execute(delete(PasswordReset).where(PasswordReset.expires_at < now))
    return result.rowcount
