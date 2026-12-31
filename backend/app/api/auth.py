"""Authentication: register, verify email, login, refresh, logout, me, delete account."""

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException, Request, Response, status
from sqlalchemy import or_, select

from app.api.deps import (
    UNAUTHORIZED,
    BreachesDep,
    CurrentUser,
    HubDep,
    LimiterDep,
    MailerDep,
    OutboxDep,
    SessionDep,
    SettingsDep,
    ViewingAsDep,
    client_ip,
    enforce,
    too_many,
)
from app.config import Settings
from app.email import Email, Mailer
from app.models import LinkPurpose, SessionStatus, ShareSession, ShareSource, ShareViewer, User
from app.realtime import AccessChanged
from app.schemas import (
    ChangePasswordIn,
    DeleteAccountIn,
    DeviceOut,
    EmailIn,
    EndAppSharesIn,
    LinkInfoOut,
    LinkTokenIn,
    LoginIn,
    RefreshIn,
    RegisteredOut,
    RegisterIn,
    SetPasswordIn,
    SetPasswordOut,
    TokenOut,
    UserOut,
    VerifyEmailIn,
)
from app.security.breached import BREACHED
from app.security.passwords import hash_password_async, needs_rehash, verify_password_async
from app.security.rate_limit import Limit, RateLimited, RateLimiter
from app.security.tokens import (
    ACCESS_TTL,
    InvalidToken,
    create_access_token,
    hash_refresh_token,
)
from app.services import (
    account_links,
    accounts,
    device_label,
    password_reset,
    refresh_tokens,
    verification,
)
from app.services import sessions as share_sessions
from app.services.safe_return import canonical_address

router = APIRouter(prefix="/auth", tags=["auth"])

# ---------- rate limits ----------
#
# A campus puts thousands of students behind a few NAT addresses (phone carriers share theirs
# too), so a per-IP limit sized for one person turns the whole campus away (owner, 2026-12-01).
# Each endpoint's main guard is therefore per account, per address, per code or sign-in, or
# for the whole service, and its per-IP limit is sized for a campus NAT. What each one stops:
#
# - Sign-in (login): guessing one account stops at 5 wrong passwords (LOGIN_FAILURES_PER_EMAIL,
#   then login_locked for 15 minutes). Per IP, LOGIN_ACCOUNTS_PER_IP counts the accounts it got
#   a password wrong for (spraying a few guesses over many accounts, as in credential stuffing,
#   which no per-account limit sees) and LOGIN_FAILURES_PER_IP its wrong passwords in all (so
#   one IP can lock out at most 100 / 5 = 20 chosen students per 15 minutes; counting accounts
#   alone let it lock 50). A right password, or a password reset, gives that account's typos
#   back, so students who mistype and then get in never add up. Tries on an account already
#   locked are given back too: no password is checked.
# - Sign-up, new code, forgot password: each sends an email. Per address, 3 per 15 minutes of
#   each kind; and one IP can have at most 10 a day sent to one inbox (EMAILS_PER_INBOX, with
#   plus tags and case counted as the same inbox: Microsoft 365 delivers riya+1@ to riya@).
#   Per inbox and IP, not per inbox: a cap on every IP together is one anyone can fill, and 10
#   forgot-password requests would then keep a student from resetting a locked account for a
#   day. Someone on the student's own network still can (the student can switch to mobile
#   data, or ask the office for a set-password link, which isn't counted); from elsewhere, an
#   inbox gets at most 10 a day per IP, within the service's budget.
#   For the whole service, settings.auth_emails_per_day bounds what really gets sent (the
#   provider's quota, which safety alerts share), and one IP may use
#   settings.auth_emails_per_ip_per_day of it (default half), so no single address can stop
#   everyone's sign-up emails for a day. A daily share, no hourly one: any hourly share big
#   enough for one hostel's sign-up session is the daily one again. But a hostel on its Wi-Fi
#   is one IP, and at the free plan's 80 a day half is 40, under the ~80 a day the staged
#   rollout signs up (owner, 2026-12-02): on a rollout day, raise the IP's share (an owner
#   decision; students on mobile data come from other IPs). Only emails really sent count.
#   A spent service or IP budget is checked before any try is counted and gets the answer the
#   provider's own refusal gets (EMAIL_NOT_SENT, a 503, with Retry-After): it is a quota, so
#   the retries its "try again in a minute" asks for use none of the student's tries. It is
#   the same answer whether or not an email would have gone out. (Budgets fill only when
#   emails go out, and forgot-password sends only to accounts, so how fast a 503 or an inbox's
#   429 arrives can hint that an account exists; "already registered" says so outright.) An
#   inbox past its own cap gets the usual 429. The per-IP request limits only bound the work
#   (an Argon2 hash per sign-up, a lookup per request), sized for a hostel's sign-up hour; a
#   breached password (422) counts there too, but the local password rules' 422s are answered
#   before any limit, and 300 an hour is far more than a day's email budget lets sign up, so
#   retries can't crowd out a hostel's sign-ups.
# - "Email already registered" (409) says an account exists, so per IP at most 20 addresses an
#   hour get it (TAKEN_PER_IP: every address is counted atomically before its lookup and given
#   back if it has no account, so a burst sent at once gets no more, and past the limit every
#   address gets the same 429): a script walking roll numbers is stopped, while a student who
#   taps Create account again (an imported student, or yesterday's sign-up) counts once.
# - Codes typed in (verify): a sign-up code allows 5 open tries, which anyone may use
#   (verification.OPEN_TRIES), then 3 more that only a try sending the sign-up's own password
#   can use (verification.OWNER_TRIES; audit run-18: a stranger could use up every code a
#   student was sent). One IP can have at most 10 codes a day sent to one inbox: 80 guesses at
#   a sign-up code for whoever holds its password (1 in 12,500). From many IPs, the service's
#   email budget caps the codes: at most 80 a day for everyone together at the default, 640
#   guesses (1 in 1,563), and spending it stops every sign-in email that day.
#   The per-IP failure limits are a bound on the work, not on guessing. A wrong sign-up code in
#   its open tries runs no Argon2, password or not. After them, every try that sends a password
#   runs one Argon2 check (on a dummy hash when there is no sign-up), at most
#   VERIFY_CONTESTED_PER_IP an hour from one IP (a right code's is given back); a wrong password
#   there gets the wrong-code answer, since the mismatch one would confirm a code uncounted.
#   Someone on the student's own IP can still fill that limit, as they can VERIFY_FAILURES_PER_IP
#   (the student can switch to mobile data), and an app that sends no password can't finish a
#   code past its open tries (owner, 2026-12-02: the password becomes required later).
# - Set-password links (an admin's, or Forgot password's since 2026-12-04, replacing reset
#   codes that anyone knowing the address could use up, audit run-19): 32 random bytes,
#   unguessable, so no try count to use up; the per-IP failure limit bounds the work. Asking
#   for one changes nothing until it is used; a newer one replaces it (one per account).
# - Refresh: a live sign-in's renewal is counted per sign-in and per account, never per IP (a
#   campus NAT carries every student's renewals), which bounds the token rows each account can
#   write (each renewal writes one, kept 37 days). A token retired in the last RETRY_WINDOW
#   while its sign-in is on may be a retry after a lost answer, which writes a row too (audit
#   run-20): counted per token (RETRIES_PER_TOKEN), not against the renewal limits, since a
#   retry refused until its window closes turns into reuse and signs the phone out (review
#   2026-12-10). Rows stay bounded: at most RETRIES_PER_TOKEN per renewal. Any other token
#   that isn't live is counted per IP, so replaying a dead one can't use up its owner's limits.
#   No per-IP ceiling on live renewals: the app reads a refused renewal as being offline, so a
#   ceiling must sit above what a campus NAT's devices send (2,000 students renewing about 4
#   times an hour each: 8,000 an hour), and N accounts renew at most 60 x N times an hour
#   between them (RENEW_PER_USER), so such a ceiling only stops someone holding over a hundred
#   accounts. Each account takes a sign-up code from the day's email budget (80 for the whole
#   service at the default), so that takes days of spending every sign-up email. Sign-up
#   refuses plus tags on the university domain (owner, 2026-12-02), so one inbox holds one
#   account.
#
# Left open: someone on a campus network can still use up its per-IP limits (fill the IP's
# login count with made-up addresses, or its "already registered" answers) and turn the rest of
# that network away for the window; any per-IP limit allows that. Sign-ins are counted on the
# IP before the password is checked (so a burst can't pass the caps), and Argon2 runs two at a
# time: if 50 students on one NAT are waiting for their check at once, the next one is turned
# away until the queue drains, right password or not. Counting only after the check would let
# a burst of wrong passwords past the 20-student bound: an owner decision, not made here.
# Requests refused for a spent email budget are not limited per IP (a few indexed counts
# each, no hash, no email). IPv6 addresses are counted one by one (not grouped by /64: a
# campus IPv6 network is often one /64, so grouping would bring the shared-address lockout
# back), so someone with many addresses gets around per-IP limits; the per-account,
# per-address and service-wide limits still hold.
REGISTER_PER_IP = Limit(max_hits=300, window_seconds=3600)
REGISTER_PER_EMAIL = Limit(max_hits=3, window_seconds=900)
TAKEN_PER_IP = Limit(max_hits=20, window_seconds=3600)
EMAILS_PER_INBOX = Limit(max_hits=10, window_seconds=24 * 3600)
LOGIN_ACCOUNTS_PER_IP = Limit(max_hits=50, window_seconds=900)
LOGIN_FAILURES_PER_IP = Limit(max_hits=100, window_seconds=900)
LOGIN_FAILURES_PER_EMAIL = Limit(max_hits=5, window_seconds=900)
# Every try on one account, right or wrong, never taken back: without it one account's own
# password could drive unlimited sign-ins, each an Argon2 run and a new refresh token (audit
# run-16). Far above what a person needs; an address with no account is counted the same.
LOGIN_TRIES_PER_EMAIL = Limit(max_hits=20, window_seconds=900)
REFUSED_REFRESH_PER_IP = Limit(max_hits=60, window_seconds=60)
RENEW_PER_SIGN_IN = Limit(max_hits=20, window_seconds=3600)  # an app renews about 4 an hour
RENEW_PER_USER = Limit(max_hits=60, window_seconds=3600)  # across all of one's sign-ins
# Retries of one retired token (a lost answer, then the retry's answer lost too, ...). The app
# retries at most once per 15-second tick, so a 3-minute window sees about 12 at worst.
RETRIES_PER_TOKEN = Limit(
    max_hits=15, window_seconds=int(refresh_tokens.RETRY_WINDOW.total_seconds())
)
# Ending the app's shares at sign-out: one call per sign-out, so a handful is plenty.
END_SHARES_PER_SIGN_IN = Limit(max_hits=10, window_seconds=3600)
VERIFY_FAILURES_PER_IP = Limit(max_hits=200, window_seconds=3600)
# Verifies past a code's open tries that send a password: each runs Argon2 (owner decision D3).
VERIFY_CONTESTED_PER_IP = Limit(max_hits=20, window_seconds=3600)
RESEND_PER_EMAIL = Limit(max_hits=3, window_seconds=900)
RESEND_PER_IP = Limit(max_hits=200, window_seconds=3600)
DELETE_FAILURES_PER_USER = Limit(max_hits=5, window_seconds=3600)
FORGOT_PER_EMAIL = Limit(max_hits=3, window_seconds=900)
FORGOT_PER_IP = Limit(max_hits=200, window_seconds=3600)
LINK_FAILURES_PER_IP = Limit(max_hits=200, window_seconds=3600)
DEVICE_SIGN_OUTS = Limit(max_hits=30, window_seconds=3600)
# Wrong current passwords: a stolen session can't guess its way to a new password.
CHANGE_FAILURES_PER_USER = Limit(max_hits=5, window_seconds=3600)
CHANGE_TRIES_PER_USER = Limit(max_hits=10, window_seconds=3600)  # right or wrong

INVALID_LOGIN = HTTPException(status.HTTP_401_UNAUTHORIZED, detail="Invalid email or password")
INVALID_REFRESH = HTTPException(status.HTTP_401_UNAUTHORIZED, detail="Invalid refresh token")
NOT_VERIFIED = HTTPException(status.HTTP_403_FORBIDDEN, detail="Email not verified")
TURNED_OFF = HTTPException(
    status.HTTP_403_FORBIDDEN,
    detail="This account has been turned off. Ask your hostel office to turn it back on.",
)
INVALID_CODE = HTTPException(status.HTTP_400_BAD_REQUEST, detail="Invalid or expired code")
# Only ever after a right code (which a 200 reveals anyway): the apps offer "Sign up again".
SIGNUP_PASSWORD_MISMATCH = HTTPException(
    status.HTTP_400_BAD_REQUEST,
    detail={
        "code": "signup_password_mismatch",
        "message": "That password doesn't match this sign-up. Check it, or sign up again to get "
        "a new code.",
    },
)
SIGNUP_RESTART = HTTPException(
    status.HTTP_409_CONFLICT,
    detail={
        "code": "signup_restart",
        "message": "This email was signed up again with a different password, so this code "
        "can't finish the sign-up. Sign up again to get a new code.",
    },
)
LOGIN_LOCKED_CODE = "login_locked"  # the apps offer a password reset when they see it


def login_locked(e: RateLimited) -> HTTPException:
    """5 wrong passwords in a row for this email (known or not: the answer is the same)."""
    return HTTPException(
        status.HTTP_429_TOO_MANY_REQUESTS,
        detail={
            "code": LOGIN_LOCKED_CODE,
            "message": "Too many wrong passwords. Reset your password to sign in now, "
            "or try again in up to 15 minutes.",
        },
        headers={"Retry-After": str(e.retry_after)},
    )


LINK_FAILED = HTTPException(
    status.HTTP_404_NOT_FOUND,
    detail="This link has expired or was already used. Use Forgot password to get a new one.",
)


def _token_pair(settings: SettingsDep, user: User, refresh: str, family_id: uuid.UUID) -> TokenOut:
    return TokenOut(
        access_token=create_access_token(
            user.id, settings.jwt_secret.get_secret_value(), session_id=family_id
        ),
        expires_in=int(ACCESS_TTL.total_seconds()),
        refresh_token=refresh,
    )


def _domain_error(settings: SettingsDep) -> HTTPException:
    domains = ", ".join(f"@{d}" for d in settings.allowed_email_domains)
    return HTTPException(
        status.HTTP_422_UNPROCESSABLE_CONTENT, detail=f"Use your university email ({domains})"
    )


EMAIL_NOT_SENT = HTTPException(
    status.HTTP_503_SERVICE_UNAVAILABLE,
    detail="We couldn't send the email just now. Please try again in a minute.",
)


INBOX_BUDGET = "email:to"


def _email_budgets(settings: Settings, to: str, ip: str) -> list[tuple[str, str, Limit]]:
    """What a sign-in email to this address, asked for from this IP, counts against."""
    day = 24 * 3600
    per_day = settings.auth_emails_per_day
    per_ip = settings.auth_emails_per_ip_per_day or per_day // 2
    return [
        # One inbox (plus tags and case are the same inbox), from one IP. See the notes above.
        (INBOX_BUDGET, f"{canonical_address(to)} {ip}", EMAILS_PER_INBOX),
        ("email:ip", ip, Limit(max_hits=per_ip, window_seconds=day)),
        ("email:all", "", Limit(max_hits=per_day, window_seconds=day)),
    ]


def _budget_refusal(e: RateLimited) -> HTTPException:
    """An inbox past its own cap was asked for too often: the usual 429. A spent service or IP
    budget is a quota, not anyone's tries: the answer the provider's own refusal gets."""
    if e.scope == INBOX_BUDGET:
        return too_many(e)
    return HTTPException(
        EMAIL_NOT_SENT.status_code,
        detail=EMAIL_NOT_SENT.detail,
        headers={"Retry-After": str(e.retry_after)},
    )


async def _check_email_budgets(limiter: RateLimiter, settings: Settings, to: str, ip: str) -> None:
    """Before anything is looked up: a spent budget refuses every request alike, whether or not
    an email would have gone out (counted only when one does: _CountedMailer)."""
    try:
        for scope, key, limit in _email_budgets(settings, to, ip):
            await limiter.check(scope, key, limit)
    except RateLimited as e:
        raise _budget_refusal(e) from None


class _CountedMailer:
    """The public sign-in endpoints' mailer: each email is counted against its budgets as it
    goes out (atomically, so a burst can't pass them together), and given back if it didn't
    go. A refusal raises RateLimited, which the services pass on as EmailNotSent's cause."""

    def __init__(self, mailer: Mailer, limiter: RateLimiter, settings: Settings, ip: str):
        self._mailer, self._limiter, self._settings, self._ip = mailer, limiter, settings, ip

    async def send(self, email: Email) -> None:
        hits = await self._limiter.hit_all(_email_budgets(self._settings, email.to, self._ip))
        try:
            await self._mailer.send(email)
        except Exception:
            await self._limiter.undo(hits)
            raise


def _not_sent(e: Exception) -> HTTPException:
    if isinstance(e.__cause__, RateLimited):  # a budget ran out between the check and the send
        return _budget_refusal(e.__cause__)
    return EMAIL_NOT_SENT


@router.post("/register", status_code=status.HTTP_202_ACCEPTED)
async def register(
    body: RegisterIn,
    request: Request,
    session: SessionDep,
    settings: SettingsDep,
    limiter: LimiterDep,
    mailer: MailerDep,
    breaches: BreachesDep,
) -> RegisteredOut:
    """Starts a sign-up and emails a code. The account is created only when the code is entered
    (POST /auth/verify-email); until then nothing about this person is kept beyond 15 minutes."""
    if not verification.email_allowed(body.email, settings):
        raise _domain_error(settings)
    if verification.plus_tagged_university_address(body.email, settings):
        # riya+1@ delivers to riya@: one inbox, one account (owner, 2026-12-02). Listed test
        # addresses keep their aliases.
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Use your university address without a + tag.",
        )
    ip = client_ip(request)
    # A spent budget first: it is a quota, so the retries it causes use none of the tries below.
    await _check_email_budgets(limiter, settings, body.email, ip)
    await enforce(limiter, "register:ip", ip, REGISTER_PER_IP)
    taken_scope = limiter.scope_for("register-taken", ip)
    try:  # checked first, so an IP past it gets nothing more (no breached-password lookups)
        await limiter.check_distinct(taken_scope, body.email, TAKEN_PER_IP)
    except RateLimited as e:
        raise too_many(e) from None
    # After the rate limit, so the endpoint can't be used to run lookups in bulk.
    if await breaches.is_breached(body.password):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail=f"Password {BREACHED}")
    await enforce(limiter, "register:email", body.email, REGISTER_PER_EMAIL)
    # Registration necessarily reveals that an email exists; TAKEN_PER_IP keeps that from being
    # usable as a bulk lookup. Every address is counted before it is looked up, atomically, and
    # given back right after if it has no account: past the limit every address gets the same
    # 429, taken or not, even in a burst that all passed the check above (audit run-17: counting
    # only taken ones made that 429 itself say "taken").
    try:
        taken_hit = await limiter.hit_distinct(taken_scope, body.email, TAKEN_PER_IP)
    except RateLimited as e:
        raise too_many(e) from None
    try:
        taken = await verification.is_registered(session, body.email)
    except Exception:
        await limiter.undo(taken_hit)  # not looked up: not an answer
        raise
    if taken:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="Email already registered")
    await limiter.undo(taken_hit)
    counted = _CountedMailer(mailer, limiter, settings, ip)
    try:
        await verification.start(session, body, settings.code_pepper.get_secret_value(), counted)
    except verification.EmailNotSent as e:
        await _fresh_open_tries(limiter, body.email)  # the new code was saved; its email failed
        raise _not_sent(e) from None
    await _fresh_open_tries(limiter, body.email)
    minutes = int(verification.CODE_TTL.total_seconds() // 60)
    return RegisteredOut(email=body.email, code_expires_in_minutes=minutes)


@router.post("/verify-email")
async def verify_email(
    body: VerifyEmailIn,
    request: Request,
    session: SessionDep,
    settings: SettingsDep,
    limiter: LimiterDep,
) -> UserOut:
    """Proves the student controls the inbox and creates the account. An address allows 5 open
    tries (given back with each new code), then 3 more for tries that send the sign-up's
    password; after that a new code must be requested. Only a correct code ever returns account
    details.

    The apps send the password chosen at sign-up, and the account is created only if it is the
    sign-up's (audit run-17: someone else could register the address again with their own
    password, and the student's code then created the account with it). Without it, a sign-up
    that held two passwords is refused (409) and must be started again. See
    verification.verify for the two tiers (audit run-18)."""
    ip = client_ip(request)
    # Every try is counted before verifying, atomically, like login, so a burst can't all pass
    # the check before any is recorded; a right code's try is given back. The code's own tries
    # and the password tier's Argon2 checks are counted inside verify.
    try:
        hits = await limiter.hit_all([("verify:ip", ip, VERIFY_FAILURES_PER_IP)])
    except RateLimited as e:
        raise too_many(e) from None
    pepper = settings.code_pepper.get_secret_value()
    try:
        user = await verification.verify(
            session,
            body.email,
            body.code,
            pepper,
            body.password,
            limiter=limiter,
            ip=ip,
            contested_limit=VERIFY_CONTESTED_PER_IP,
        )
    except RateLimited as e:  # the password tier's Argon2 checks, from this IP
        raise too_many(e) from None
    except verification.VerificationFailed:
        raise INVALID_CODE from None
    except verification.PasswordMismatch:
        raise SIGNUP_PASSWORD_MISMATCH from None
    except verification.SignUpReplaced:
        await limiter.undo(hits)  # the right code: not a guess
        raise SIGNUP_RESTART from None
    await limiter.undo(hits)
    return UserOut.model_validate(user)


@router.post("/resend-verification", status_code=status.HTTP_202_ACCEPTED)
async def resend_verification(
    body: EmailIn,
    request: Request,
    session: SessionDep,
    settings: SettingsDep,
    limiter: LimiterDep,
    mailer: MailerDep,
) -> Response:
    """202 whether or not a sign-up is pending: the response never says which emails exist."""
    email = body.email.lower()
    ip = client_ip(request)
    await _check_email_budgets(limiter, settings, email, ip)  # first: see register
    await enforce(limiter, "resend:ip", ip, RESEND_PER_IP)
    await enforce(limiter, "resend:email", email, RESEND_PER_EMAIL)
    counted = _CountedMailer(mailer, limiter, settings, ip)
    try:
        await verification.resend(session, email, settings.code_pepper.get_secret_value(), counted)
    except verification.EmailNotSent as e:
        await _fresh_open_tries(limiter, email)  # the new code was saved; its email failed
        raise _not_sent(e) from None
    # An address with no sign-up gets them back too (the same work), so which tier a verify
    # lands in afterwards doesn't say whether one is pending.
    await _fresh_open_tries(limiter, email)
    return Response(status_code=status.HTTP_202_ACCEPTED)


async def _fresh_open_tries(limiter: RateLimiter, email: str) -> None:
    """A new code gets open tries of its own (verification.open_key). Only once it has been
    saved (audit run-19: given back first, a register that then failed left the old code with
    fresh tries)."""
    await limiter.reset(verification.OPEN_SCOPE, verification.open_key(email))


@router.post("/forgot-password", status_code=status.HTTP_202_ACCEPTED)
async def forgot_password(
    body: EmailIn,
    request: Request,
    session: SessionDep,
    settings: SettingsDep,
    limiter: LimiterDep,
    mailer: MailerDep,
) -> Response:
    """Emails a one-time set-password link if an account that's on uses this address (a turned
    off one couldn't sign in with it). Always 202: the response never says which emails have
    accounts. Asking changes nothing else: the password keeps working until the link is used."""
    email = body.email.lower()
    ip = client_ip(request)
    await _check_email_budgets(limiter, settings, email, ip)  # first: see register
    await enforce(limiter, "forgot:ip", ip, FORGOT_PER_IP)
    await enforce(limiter, "forgot:email", email, FORGOT_PER_EMAIL)
    user = await session.scalar(select(User).where(User.email == email))
    if user is not None:
        # Locked and read again before the link is saved: an admin changing the address (or
        # turning the account off) meanwhile deletes its links first, and a link saved after
        # that would reach the old inbox (review, 2026-12-05). Like every password change.
        await refresh_tokens.lock_user(session, user.id)
        user = await session.get(User, user.id, populate_existing=True)
    if user is None or user.email != email or user.deactivated_at is not None:
        await session.commit()
        return Response(status_code=status.HTTP_202_ACCEPTED)
    purpose = _forgot_purpose(user)
    uid, name = user.id, user.name
    await session.commit()  # no lock held while the email goes out
    # Emailed first, saved after: the new link replaces the one the student may hold only once
    # its own email is out (audit run-20). A request refused for a spent budget, or whose email
    # fails, leaves the account's link as it was, whatever other requests do meanwhile.
    try:
        hits = await limiter.hit_all(_email_budgets(settings, email, ip))
    except RateLimited as e:
        raise _budget_refusal(e) from None
    token = account_links.new_token()
    try:
        await account_links.email_link(
            mailer, to=email, name=name, purpose=purpose, token=token, web_url=settings.web_url
        )
    except account_links.EmailNotSent:
        await limiter.undo(hits)
        raise EMAIL_NOT_SENT from None
    # Saved under the lock, and only if the account is still the one emailed: an admin who
    # changed the address, turned the account off or reset it meanwhile wins (that link went
    # out after this one; this one, never saved, just doesn't work).
    await refresh_tokens.lock_user(session, uid)
    now_user = await session.get(User, uid, populate_existing=True)
    if (
        now_user is not None
        and now_user.email == email
        and now_user.deactivated_at is None
        and _forgot_purpose(now_user) is purpose
    ):
        pepper = settings.code_pepper.get_secret_value()
        await account_links.issue(
            session, uid, purpose, pepper, created_by=None, token=token, sent_at=datetime.now(UTC)
        )
    await session.commit()
    return Response(status_code=status.HTTP_202_ACCEPTED)


def _forgot_purpose(user: User) -> LinkPurpose:
    """An imported student who lost (or let expire) their set-up email gets a fresh invite. An
    account an admin reset has no password, and its new link says so and lasts as long as the
    office's (which it replaces: it reaches the same inbox). Everyone else gets a forgot link:
    their password keeps working until it is used."""
    if user.email_verified_at is None:
        return LinkPurpose.INVITE
    if not account_links.has_password(user):
        return LinkPurpose.RESET
    return LinkPurpose.FORGOT


@router.post("/password-link")
async def password_link_info(
    body: LinkTokenIn,
    request: Request,
    session: SessionDep,
    settings: SettingsDep,
    limiter: LimiterDep,
) -> LinkInfoOut:
    """Whose set-password link this is, so the page can greet them (404 if it doesn't work).
    A POST, so the token never lands in an access log."""
    ip = client_ip(request)
    try:
        await limiter.check("link:ip", ip, LINK_FAILURES_PER_IP)
    except RateLimited as e:
        raise too_many(e) from None
    pepper = settings.code_pepper.get_secret_value()
    try:
        user = await account_links.peek(session, body.token, pepper)
    except account_links.LinkFailed:
        await limiter.record("link:ip", ip)
        raise LINK_FAILED from None
    return LinkInfoOut(name=user.name, email=user.email, invite=user.email_verified_at is None)


@router.post("/set-password")
async def set_password(
    body: SetPasswordIn,
    request: Request,
    session: SessionDep,
    settings: SettingsDep,
    limiter: LimiterDep,
    breaches: BreachesDep,
    notices: OutboxDep,
) -> SetPasswordOut:
    """Chooses a password with a set-password link (an admin's, or one asked for with Forgot
    password). The link then stops working, the email counts as verified, every device is
    signed out, and (unless it was the first password) the account is emailed a notice."""
    ip = client_ip(request)
    try:
        await limiter.check("link:ip", ip, LINK_FAILURES_PER_IP)
    except RateLimited as e:
        raise too_many(e) from None
    try:
        user, notice = await account_links.finish(
            session, body.token, body.password, settings.code_pepper.get_secret_value(), breaches
        )
    except account_links.LinkFailed:
        await limiter.record("link:ip", ip)
        raise LINK_FAILED from None
    except account_links.WeakPassword as e:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, detail=f"Password {e.problem}"
        ) from None
    # A locked-out login (too many wrong passwords) shouldn't outlive the password that fixes
    # it, and like a right password, it shows this account's typos from this IP were theirs.
    await limiter.reset("login:email", user.email)
    await limiter.reset(limiter.scope_for("login:ip", ip), user.email)
    notices.send_now([notice] if notice is not None else [])
    return SetPasswordOut(email=user.email)


@router.post("/reset-password", status_code=status.HTTP_410_GONE, include_in_schema=False)
async def reset_password_gone() -> Response:
    """The 6-digit reset code is gone (2026-12-04): apps without the 1.25.3 update still show
    its screen, and show this message, whatever they send."""
    raise HTTPException(
        status.HTTP_410_GONE,
        detail="Password reset now uses a link: open the link in the email we sent you",
    )


@router.post("/login")
async def login(
    body: LoginIn,
    request: Request,
    session: SessionDep,
    settings: SettingsDep,
    limiter: LimiterDep,
) -> TokenOut:
    email = body.email.lower()
    # Every try is counted before verifying, atomically (so a burst can't all pass the check
    # before any is recorded), and a locked email stays locked even with the right password.
    # A right password takes its tries back below, so only wrong ones add up.
    ip_scope = limiter.scope_for("login:ip", client_ip(request))
    try:
        ip_hits = await limiter.hit_distinct(
            ip_scope, email, LOGIN_ACCOUNTS_PER_IP, LOGIN_FAILURES_PER_IP
        )
    except RateLimited as e:
        raise too_many(e) from None
    try:
        email_hits = await limiter.hit_all([("login:email", email, LOGIN_FAILURES_PER_EMAIL)])
    except RateLimited as e:
        await limiter.undo(ip_hits)  # no password is checked while locked: not a guess
        raise login_locked(e) from None
    try:  # after the lock, so a locked account keeps saying so (and offering a reset)
        await limiter.hit("login:tries", email, LOGIN_TRIES_PER_EMAIL)
    except RateLimited as e:
        await limiter.undo([*ip_hits, *email_hits])  # no password is checked: not a guess
        raise too_many(e) from None

    user = (await session.execute(select(User).where(User.email == email))).scalar_one_or_none()
    checked = user.password_hash if user else None
    # Argon2 runs a few at a time and a rush queues for it: hold no connection while waiting
    # (audit run-17). The row is read again, locked, below.
    await session.commit()
    if not await verify_password_async(checked, body.password):
        try:  # this wrong password may have been the 5th in a row: say so now
            await limiter.check("login:email", email, LOGIN_FAILURES_PER_EMAIL)
        except RateLimited as e:
            raise login_locked(e) from None
        raise INVALID_LOGIN
    assert user is not None and checked is not None
    # A hash made with older parameters is replaced; made now, before the row lock below, which
    # would otherwise be held while it waits for Argon2. Saved only if the sign-in succeeds, so
    # not made for an account this sign-in will refuse (it would cost a run on every try).
    renew = needs_rehash(checked) and user.active and user.email_verified
    rehashed = await hash_password_async(body.password) if renew else None
    # Like every sign-out (refresh_tokens.lock_user): a reset, password change or turn-off at
    # this moment either waits for this sign-in and then ends it, or finishes first, and then
    # the password checked above is no longer the account's.
    locked = await session.scalar(
        select(User)
        .where(User.id == user.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if locked is None or locked.password_hash != checked:
        raise INVALID_LOGIN
    user = locked

    # The password was right: this try and the account's earlier typos from this IP weren't
    # guesses, so the account's place on the IP's count goes back.
    await limiter.reset(ip_scope, email)
    await limiter.reset("login:email", email)
    if not user.active:
        raise TURNED_OFF  # only revealed after the correct password; first, so a turned-off
        # account that was never verified isn't sent to the verify page
    if not user.email_verified:
        raise NOT_VERIFIED  # likewise
    if rehashed is not None:
        user.password_hash = rehashed  # under the lock: still the hash that was checked
    family = uuid.uuid4()  # this sign-in: one entry in the signed-in devices list
    device = device_label.label(body.device, body.user_agent or request.headers.get("user-agent"))
    refresh = await refresh_tokens.issue(session, user.id, family_id=family, device=device)
    await session.commit()
    return _token_pair(settings, user, refresh, family)


@router.post("/refresh")
async def refresh(
    body: RefreshIn,
    request: Request,
    session: SessionDep,
    settings: SettingsDep,
    limiter: LimiterDep,
) -> TokenOut:
    # Counted before rotating, so a refused renewal leaves the token unspent. See the notes on
    # the limits above: renewals per sign-in and per account, a maybe-retry per token, anything
    # else per IP.
    renewing = await refresh_tokens.renewing_sign_in(session, body.refresh_token)
    try:
        if renewing is None:
            await limiter.hit("refresh:ip", client_ip(request), REFUSED_REFRESH_PER_IP)
        elif renewing.retry:
            token_key = hash_refresh_token(body.refresh_token).hex()
            await limiter.hit("refresh:retry", token_key, RETRIES_PER_TOKEN)
        else:
            await limiter.hit_all(
                [
                    ("refresh:sign-in", str(renewing.family_id), RENEW_PER_SIGN_IN),
                    ("refresh:user", str(renewing.user_id), RENEW_PER_USER),
                ]
            )
    except RateLimited as e:
        raise too_many(e) from None
    try:
        rotated = await refresh_tokens.rotate(session, body.refresh_token)
    except InvalidToken:
        raise INVALID_REFRESH from None
    user = await session.get(User, rotated.user_id)
    if user is None or not user.active:  # turning off revokes these; defense in depth
        raise INVALID_REFRESH
    return _token_pair(settings, user, rotated.token, rotated.family_id)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(body: RefreshIn, session: SessionDep) -> Response:
    await refresh_tokens.revoke_by_token(session, body.refresh_token)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/logout/app-shares", status_code=status.HTTP_204_NO_CONTENT)
async def end_app_shares(
    body: EndAppSharesIn,
    request: Request,
    session: SessionDep,
    limiter: LimiterDep,
    hub: HubDep,
) -> Response:
    """Sign-out in the app ends the shares the phone was sending, like a stop (audit run-26).
    The app signs out on the phone once it stops waiting for the server, so a stop it could
    not send has no access token left: the sign-in's refresh token speaks for it instead, sent
    just before /auth/logout revokes it. Only the token owner's own shares started in the app;
    a safe-return share (source outing) keeps running, as the app's own stop leaves it. The
    answer is 204 whatever was found."""
    renewing = await refresh_tokens.renewing_sign_in(session, body.refresh_token)
    try:
        if renewing is None:
            await limiter.hit("logout-shares:ip", client_ip(request), REFUSED_REFRESH_PER_IP)
        else:
            key = str(renewing.family_id)
            await limiter.hit("logout-shares:sign-in", key, END_SHARES_PER_SIGN_IN)
    except RateLimited as e:
        raise too_many(e) from None
    if renewing is None:
        return Response(status_code=status.HTTP_204_NO_CONTENT)
    owned = list(
        (
            await session.execute(
                select(ShareSession.id).where(
                    ShareSession.id.in_(set(body.session_ids)),
                    ShareSession.sharer_id == renewing.user_id,
                    ShareSession.source == ShareSource.APP,
                    ShareSession.status == SessionStatus.ACTIVE,
                )
            )
        ).scalars()
    )
    for share_id in owned:
        if await share_sessions.end(
            session, share_id, status=SessionStatus.REVOKED, reason="stopped_by_sharer"
        ):
            await hub.publish(AccessChanged(share_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------- signed-in devices (a lost phone) ----------


def _current(request: Request) -> uuid.UUID | None:
    return getattr(request.state, "session_id", None)


@router.get("/devices")
async def list_devices(user: CurrentUser, request: Request, session: SessionDep) -> list[DeviceOut]:
    """Where this account is signed in, most recently active first."""
    current = _current(request)
    found = await refresh_tokens.devices(session, user.id)
    await session.commit()
    return [
        DeviceOut(
            id=d.id,
            device=d.device,
            signed_in_at=d.signed_in_at,
            last_active_at=d.last_active_at,
            current=d.id == current,
        )
        for d in found
    ]


@router.delete("/devices/{device_id}", status_code=status.HTTP_204_NO_CONTENT)
async def sign_out_device(
    device_id: uuid.UUID, user: CurrentUser, session: SessionDep, limiter: LimiterDep
) -> Response:
    """Signs that device out at once: its sign-in stops working and it gets no more pushes.
    For a lost phone, also change the password (that signs out everywhere)."""
    await enforce(limiter, "devices:user", str(user.id), DEVICE_SIGN_OUTS)
    if not await refresh_tokens.sign_out_device(session, user.id, device_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="No such device")
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/devices/sign-out-others")
async def sign_out_other_devices(
    user: CurrentUser, request: Request, session: SessionDep, limiter: LimiterDep
) -> dict[str, int]:
    """Every device except this one. Older apps' tokens (no device id) are all signed out."""
    await enforce(limiter, "devices:user", str(user.id), DEVICE_SIGN_OUTS)
    current = _current(request)
    if current is None:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail="Sign out and back in on this device first, then try again.",
        )
    return {"signed_out": await refresh_tokens.sign_out_others(session, user.id, current)}


@router.get("/me")
async def me(user: CurrentUser, viewing_as: ViewingAsDep) -> UserOut:
    """The signed-in account. While a developer views as a role (X-View-As-Role), `role` is
    that role and `viewing_as` names it, so the clients show that role's screens; everything
    else stays the developer's own."""
    out = UserOut.model_validate(user)
    if viewing_as is not None:
        out.role = out.viewing_as = viewing_as.value
    return out


@router.post("/change-password")
async def change_password(
    body: ChangePasswordIn,
    user: CurrentUser,
    request: Request,
    session: SessionDep,
    limiter: LimiterDep,
    breaches: BreachesDep,
    notices: OutboxDep,
) -> dict[str, int | bool]:
    """A new password, knowing the current one. Every other device is signed out; this one
    stays signed in (unless it signed in before devices had ids: then it's signed out too).
    The account is emailed a notice."""
    current = _current(request)
    await session.commit()  # the sign-in check is done: hold no connection while waiting below
    uid = str(user.id)
    # Every try runs argon2 (slow on purpose), so every try is counted, atomically, before it
    # runs; a wrong current password also counts toward the tighter guessing limit.
    try:
        failure_hit, _ = await limiter.hit_all(
            [
                ("change:user", uid, CHANGE_FAILURES_PER_USER),
                ("change-try:user", uid, CHANGE_TRIES_PER_USER),
            ]
        )
    except RateLimited as e:
        raise too_many(e) from None
    try:
        signed_out, notice = await password_reset.change(
            session, user, body.current_password, body.password, breaches, current
        )
    except password_reset.WrongPassword:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, detail="Your current password isn't right"
        ) from None
    except password_reset.SignedOut:
        raise UNAUTHORIZED from None
    except password_reset.WeakPassword as e:
        await limiter.undo([failure_hit])  # the current password was right
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, detail=f"Password {e.problem}"
        ) from None
    await limiter.undo([failure_hit])
    await limiter.reset("login:email", user.email.lower())  # an old lockout ends here too
    notices.send_now([notice] if notice is not None else [])
    return {"signed_out": signed_out, "still_signed_in": current is not None}


@router.post("/delete-account", status_code=status.HTTP_204_NO_CONTENT)
async def delete_account(
    body: DeleteAccountIn,
    user: CurrentUser,
    request: Request,
    session: SessionDep,
    limiter: LimiterDep,
    hub: HubDep,
) -> Response:
    """Permanently delete the account and the person's data: shares and their locations,
    viewers, contacts, devices, tokens and push tokens, codes, gate scans, the access log.

    The hostel's record stays: the student's outings, with their escalations and corrections
    and the requests they used, are detached from the account and keep the name and roll no.
    (and the hostel) as they were, until the sweep purges them once the campus retention
    period has passed since the deletion (app/services/accounts.py, app/jobs/expiry.py).

    Refused (409) while the student is out or a late escalation or Help request is still
    open, and for the last admin who can sign in, like turning an account off."""
    # Every try is counted before verifying, atomically, like login: a burst can't all pass
    # the check before any is recorded. A right password deletes the account, count and all.
    try:
        hits = await limiter.hit_all([("delete:user", str(user.id), DELETE_FAILURES_PER_USER)])
    except RateLimited as e:
        raise too_many(e) from None
    current = _current(request)
    checked = user.password_hash
    await session.commit()  # the sign-in check is done: hold no connection while Argon2 queues
    if not await verify_password_async(checked, body.password):
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="That password isn't right")
    # Like a password change (password_reset.change): a reset, sign-out or turn-off that landed
    # while Argon2 ran wins. Read again under the account lock, which is held to the end.
    await refresh_tokens.lock_user(session, user.id)
    fresh = await session.get(User, user.id, populate_existing=True)
    if fresh is None or fresh.password_hash != checked:
        await session.rollback()
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="That password isn't right")
    if not fresh.active or (
        current is not None and not await refresh_tokens.is_live(session, user.id, current)
    ):
        await session.rollback()
        raise UNAUTHORIZED
    user = fresh
    if refused := await accounts.deletion_refused(session, user):
        await session.rollback()  # releases the account lock
        await limiter.undo(hits)  # the password was right: not a guess
        raise HTTPException(status.HTTP_409_CONFLICT, detail=refused)

    # Live shares this account is part of: as the sharer, or watching someone else's.
    affected = list(
        (
            await session.execute(
                select(ShareSession.id)
                .outerjoin(ShareViewer, ShareViewer.session_id == ShareSession.id)
                .where(
                    ShareSession.status == SessionStatus.ACTIVE,
                    or_(ShareSession.sharer_id == user.id, ShareViewer.viewer_user_id == user.id),
                )
                .distinct()
            )
        ).scalars()
    )
    await accounts.detach_records(session, user, datetime.now(UTC))
    await session.delete(user)
    await session.commit()
    for session_id in affected:  # after commit: open streams re-check and end
        await hub.publish(AccessChanged(session_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)
