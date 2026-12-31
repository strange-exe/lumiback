"""Sign-up with email ownership proof: allowed domains, pending registrations, 6-digit codes.

No user row exists until the student enters the code sent to their inbox. Until then the
sign-up lives in pending_registrations, which expires and is swept away.
"""

import hashlib
import hmac
import logging
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import case, delete, func, select, true, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.email import Mailer
from app.email_templates import verification_email
from app.models import PendingRegistration, User
from app.schemas import RegisterIn
from app.security.passwords import hash_password_async, verify_password_async
from app.security.rate_limit import Limit, RateLimited, RateLimiter

logger = logging.getLogger(__name__)

CODE_TTL = timedelta(minutes=15)
MAX_ATTEMPTS = 5

# Verifying a code has two tiers (audit run-18: a stranger could use up each code with 5 wrong
# guesses, and every verify that sent a password ran Argon2 before its code was compared).
# Open: an address's first MAX_ATTEMPTS tries, counted in the rate limiter per address (the window
# is a code's lifetime; register and resend give them back), whoever sends them; a wrong code is
# refused before any password is checked. Password: after those, only a try that sends the
# sign-up's own password counts against it (OWNER_TRIES wrong codes, in attempts), and each
# runs one Argon2 check, limited per IP (the caller passes the limit).
OPEN_SCOPE = "verify:code"
CONTESTED_SCOPE = "verify:argon2"
OPEN_TRIES = Limit(max_hits=MAX_ATTEMPTS, window_seconds=CODE_TTL.total_seconds())
OWNER_TRIES = 3  # owner decision D1 (2026-12-02)
_NO_CODE = bytes(32)  # compared when there is no sign-up, so that work is the same


class EmailNotSent(Exception):
    """The email provider refused or could not be reached; the student should try again."""


class VerificationFailed(Exception):
    """No pending sign-up, expired, too many attempts, or wrong code (indistinguishable)."""


class PasswordMismatch(Exception):
    """The right code with a password that isn't the sign-up's (counted as a try)."""


class SignUpReplaced(Exception):
    """The right code, no password, for a sign-up that held more than one password: the code
    alone can't say whose password the account would get. The sign-up is dropped, so signing
    up again starts a clean one."""


def email_allowed(email: str, settings: Settings) -> bool:
    local, _, domain = email.lower().rpartition("@")
    if domain in settings.allowed_email_domains:
        return True
    # A listed test address, or one of its plus aliases (you+test1@gmail.com -> you@gmail.com).
    return f"{local.split('+', 1)[0]}@{domain}" in settings.allowed_test_emails


def plus_tagged_university_address(email: str, settings: Settings) -> bool:
    local, _, domain = email.lower().rpartition("@")
    return "+" in local and domain in settings.allowed_email_domains


def _hash(pepper: str, email: str, code: str) -> bytes:
    # Bound to the address: the same 6 digits hash differently for every sign-up.
    return hmac.new(pepper.encode(), f"{email}:{code}".encode(), hashlib.sha256).digest()


def _new_code() -> str:
    return f"{secrets.randbelow(10**6):06d}"


def open_key(email: str) -> str:
    """The rate-limiter key for an address's open tries (stored only as an HMAC, like every key).
    Per address, not per code: a sign-up ending (expired and swept, or verified) must not give
    them back, or which tier a try lands in would say one had been waiting. Register and resend
    give them back (reset), alike whether or not a sign-up is waiting."""
    return email


async def _send_code(mailer: Mailer, email: str, name: str, code: str) -> None:
    try:
        await mailer.send(
            verification_email(
                to=email, name=name, code=code, minutes=int(CODE_TTL.total_seconds() // 60)
            )
        )
    except Exception as e:
        # The type only: the error's text (or its traceback) can quote the address.
        logger.error("could not send verification email (%s)", type(e).__name__)
        raise EmailNotSent from e


async def is_registered(session: AsyncSession, email: str) -> bool:
    """Whether an account uses this email. Ends its transaction: no connection is held across
    what a sign-up does next (Argon2, which queues in a rush, and the email)."""
    exists = await session.scalar(select(User.id).where(User.email == email))
    await session.commit()
    return exists is not None


async def start(session: AsyncSession, body: RegisterIn, pepper: str, mailer: Mailer) -> None:
    """Create or replace the pending sign-up for this email, and send it a fresh code. For an
    address is_registered found free (one taken since can't verify: see verify)."""
    # Expired or not: an expired sign-up the sweep hasn't removed yet is still one whose student
    # may be waiting for a code, so its password and mark count like a live one's.
    previous = await session.scalar(
        select(PendingRegistration.password_hash).where(PendingRegistration.email == body.email)
    )
    await session.commit()  # Argon2 queues in a rush: hold no connection while it runs
    password_hash = await hash_password_async(body.password)
    # Always compared, on a dummy hash when there is no sign-up: otherwise register would take
    # longer exactly when someone is signing up with this address.
    same = await verify_password_async(previous, body.password)
    differs = previous is not None and not same
    code = _new_code()
    values = {
        "name": body.name,
        "roll_no": body.roll_no,
        "password_hash": password_hash,
        "code_hash": _hash(pepper, body.email, code),
        "attempts": 0,
        "expires_at": datetime.now(UTC) + CODE_TTL,
    }
    # Replacing (not refusing) a pending sign-up means nobody can lock an address they don't own:
    # whoever reads the inbox gets the newest code. A sign-up registered again with another
    # password is marked, so the code alone can't finish it (verify): the mark is evaluated
    # against the row being replaced, expired or not. The same password keeps the mark
    # (registering someone else's twice mustn't clear it), and a row that changed since it was
    # read above is marked, to be safe. Only a sign-up that is gone (verified, swept, or
    # dropped by verify) starts fresh.
    replaced = true()
    if previous is not None:
        # Still the row read above: marked if it was already, or if this password differs.
        kept = true() if differs else PendingRegistration.password_replaced
        replaced = case((PendingRegistration.password_hash == previous, kept), else_=true())
    await session.execute(
        insert(PendingRegistration)
        .values(email=body.email, password_replaced=False, **values)
        .on_conflict_do_update(
            index_elements=["email"],
            set_={**values, "password_replaced": replaced, "created_at": func.now()},
        )
    )
    await session.commit()
    await _send_code(mailer, body.email, body.name, code)


async def resend(session: AsyncSession, email: str, pepper: str, mailer: Mailer) -> None:
    """New code for a pending sign-up. Silently does nothing if there is none."""
    pending = await session.get(PendingRegistration, email, with_for_update=True)
    if pending is None:
        await session.rollback()
        return
    code = _new_code()
    pending.code_hash = _hash(pepper, email, code)
    pending.attempts = 0
    pending.expires_at = datetime.now(UTC) + CODE_TTL
    await session.commit()
    await _send_code(mailer, email, pending.name, code)


@dataclass(frozen=True)
class _Snapshot:
    """The sign-up as read before Argon2 runs, with no lock or transaction kept."""

    code_hash: bytes
    password_hash: str
    expires_at: datetime
    password_replaced: bool


async def _snapshot(session: AsyncSession, email: str) -> _Snapshot | None:
    row = (
        await session.execute(
            select(
                PendingRegistration.code_hash,
                PendingRegistration.password_hash,
                PendingRegistration.expires_at,
                PendingRegistration.password_replaced,
            ).where(PendingRegistration.email == email)
        )
    ).one_or_none()
    await session.commit()  # Argon2 queues in a rush: hold no connection while it runs
    return None if row is None else _Snapshot(*row)


async def _locked(session: AsyncSession, email: str) -> PendingRegistration | None:
    return await session.get(
        PendingRegistration, email, with_for_update=True, populate_existing=True
    )


def _unchanged(pending: PendingRegistration | None, snap: _Snapshot | None) -> bool:
    """Read again, locked, after Argon2: still the sign-up that was checked, and still live."""
    return (
        pending is not None
        and snap is not None
        and pending.code_hash == snap.code_hash
        and pending.password_hash == snap.password_hash
        and pending.expires_at > datetime.now(UTC)
    )


async def verify(
    session: AsyncSession,
    email: str,
    code: str,
    pepper: str,
    password: str | None = None,
    *,
    limiter: RateLimiter,
    ip: str,
    contested_limit: Limit,
) -> User:
    """The right code turns the pending sign-up into a verified user, in one transaction.

    With the password chosen at sign-up, the account is created only if it is the sign-up's
    (so whoever reads the inbox knows the password the account gets). Without it (apps from
    before it was sent), only a sign-up that never held another password can be finished.

    An address's first MAX_ATTEMPTS tries are open (OPEN_TRIES, given back when a new code is
    saved): anyone's wrong code uses one,
    and is refused before any password is checked (no Argon2). Once they are gone, only a try
    that sends a password is looked at, and only one with the sign-up's own password can use up
    the sign-up (OWNER_TRIES wrong codes), so nobody can lock an address they don't own (audit
    run-18). Each such try runs Argon2 (on a dummy hash when there is no sign-up), counted per
    IP (contested_limit, raising RateLimited), and does the same database work whatever the
    password; a wrong password there gets the wrong-code answer, never the mismatch one."""
    email = email.lower()
    snap = await _snapshot(session, email)
    offered = _hash(pepper, email, code)
    try:
        await limiter.hit(OPEN_SCOPE, open_key(email), OPEN_TRIES)
    except RateLimited:
        if password is None:
            raise VerificationFailed from None  # an app from before it sent the password
        return await _password_tier(
            session, email, offered, password, snap, limiter, ip, contested_limit
        )
    return await _open_tier(session, email, offered, password, snap)


async def _open_tier(
    session: AsyncSession,
    email: str,
    offered: bytes,
    password: str | None,
    snap: _Snapshot | None,
) -> User:
    right = hmac.compare_digest(snap.code_hash if snap is not None else _NO_CODE, offered)
    if snap is None or snap.expires_at <= datetime.now(UTC) or not right:
        raise VerificationFailed  # its open try stays counted
    ok = False
    if password is not None:
        ok = await verify_password_async(snap.password_hash, password)
    pending = await _locked(session, email)
    if not _unchanged(pending, snap):
        await session.rollback()
        raise VerificationFailed
    if password is None and pending.password_replaced:
        await session.delete(pending)
        await session.commit()
        raise SignUpReplaced
    if password is not None and not ok:
        await session.rollback()  # its open try stays counted, like a wrong code
        raise PasswordMismatch
    return await _create(session, pending, email)


async def _password_tier(
    session: AsyncSession,
    email: str,
    offered: bytes,
    password: str,
    snap: _Snapshot | None,
    limiter: RateLimiter,
    ip: str,
    contested_limit: Limit,
) -> User:
    hits = await limiter.hit_all([(CONTESTED_SCOPE, ip, contested_limit)])
    ok = await verify_password_async(snap.password_hash if snap is not None else None, password)
    pending = await _locked(session, email)  # taken whether or not there is a sign-up
    same = _unchanged(pending, snap)
    live = same and ok and pending.attempts < OWNER_TRIES
    if live and hmac.compare_digest(pending.code_hash, offered):
        user = await _create(session, pending, email)
        await limiter.undo(hits)  # the right code and password: not a guess
        return user
    # The same statement whatever was found (one row or none, counted or not), so timing says
    # nothing about the password: only a wrong code sent with the sign-up's own one counts.
    counted = 1 if live else 0
    await session.execute(
        update(PendingRegistration)
        .where(PendingRegistration.email == email)
        .values(attempts=PendingRegistration.attempts + counted)
        .execution_options(synchronize_session=False)
    )
    await session.commit()
    raise VerificationFailed


async def _create(session: AsyncSession, pending: PendingRegistration, email: str) -> User:
    now = datetime.now(UTC)
    user = User(
        name=pending.name,
        email=email,
        password_hash=pending.password_hash,
        roll_no=pending.roll_no,
        email_verified_at=now,
    )
    try:
        # The delete goes first and everything is inside the try: an ORM statement autoflushes
        # pending rows, so with the user added first a taken address would fail inside the
        # DELETE and escape this handler as a 500.
        await session.execute(delete(PendingRegistration).where(PendingRegistration.email == email))
        session.add(user)
        await session.commit()
    except IntegrityError:
        # The address is taken: someone verified it a moment ago, or the office gave it to an
        # existing account. This sign-up is moot.
        await session.rollback()
        raise VerificationFailed from None
    await session.refresh(user)
    return user


async def delete_expired(session: AsyncSession, now: datetime) -> int:
    result = await session.execute(
        delete(PendingRegistration).where(PendingRegistration.expires_at < now)
    )
    return result.rowcount
