"""Sign-up with email ownership proof: allowed domains, pending registrations, 6-digit codes.

No user row exists until the student enters the code sent to their inbox. Until then the
sign-up lives in pending_registrations, which expires and is swept away.
"""

import hashlib
import hmac
import logging
import secrets
from datetime import UTC, datetime, timedelta

from sqlalchemy import case, delete, func, select, true
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.email import Mailer
from app.email_templates import verification_email
from app.models import PendingRegistration, User
from app.schemas import RegisterIn
from app.security.passwords import hash_password_async, verify_password_async

logger = logging.getLogger(__name__)

CODE_TTL = timedelta(minutes=15)
MAX_ATTEMPTS = 5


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


async def _send_code(mailer: Mailer, email: str, name: str, code: str) -> None:
    try:
        await mailer.send(
            verification_email(
                to=email, name=name, code=code, minutes=int(CODE_TTL.total_seconds() // 60)
            )
        )
    except Exception as e:
        logger.exception("could not send verification email")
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


async def verify(
    session: AsyncSession, email: str, code: str, pepper: str, password: str | None = None
) -> User:
    """The right code turns the pending sign-up into a verified user, in one transaction.

    With the password chosen at sign-up, the account is created only if it is the sign-up's
    (so whoever reads the inbox knows the password the account gets). Without it (apps from
    before it was sent), only a sign-up that never held another password can be finished.
    Nothing about the password is answered without the right code: it is checked (Argon2, on a
    dummy hash when there is no sign-up) before the code is compared, and only changes the
    answer after a right code."""
    email = email.lower()
    checked: str | None = None
    password_ok = False
    if password is not None:
        checked = await session.scalar(
            select(PendingRegistration.password_hash).where(PendingRegistration.email == email)
        )
        await session.commit()  # Argon2 queues in a rush: hold no connection while it runs
        password_ok = await verify_password_async(checked, password)
    # Read again, locked: a sign-up registered again while Argon2 ran is not the one checked.
    pending = await session.get(
        PendingRegistration, email, with_for_update=True, populate_existing=True
    )
    now = datetime.now(UTC)
    if pending is None or pending.expires_at <= now or pending.attempts >= MAX_ATTEMPTS:
        await session.rollback()
        raise VerificationFailed
    if password is not None and pending.password_hash != checked:
        await session.rollback()  # no code was compared: not a try
        raise VerificationFailed

    if not hmac.compare_digest(pending.code_hash, _hash(pepper, email, code)):
        pending.attempts += 1  # at MAX_ATTEMPTS the code is dead until a new one is sent
        await session.commit()
        raise VerificationFailed

    if password is None and pending.password_replaced:
        await session.delete(pending)
        await session.commit()
        raise SignUpReplaced
    if password is not None and not password_ok:
        pending.attempts += 1  # like a wrong code
        await session.commit()
        raise PasswordMismatch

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
