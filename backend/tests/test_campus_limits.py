"""A campus puts thousands of students behind a few NAT addresses, so a per-IP limit sized for
one person turns away a whole campus. Each per-IP limit here is sized for a campus NAT, and
what keeps each endpoint safe is a limit per address, per code, per sign-in, or overall.
Login and refresh have theirs in test_auth.py."""

import asyncio
from collections import Counter

import httpx
import pytest

from app.api import auth
from app.api.deps import too_many
from app.email import Email, MemoryMailer
from app.security.rate_limit import Limit, RateLimited
from app.services import verification
from tests.helpers import PASSWORD, from_ip, last_code, register, too_many_message

EMAIL = "riya@geu.ac.in"
DAY = 24 * 3600


def _register(client, email: str, headers: dict[str, str] | None = None):
    body = {"name": "Riya", "email": email, "password": PASSWORD}
    return client.post("/auth/register", json=body, headers=headers)


def _mail(client, path: str, email: str, headers: dict[str, str] | None = None):
    return client.post(f"/auth/{path}", json={"email": email}, headers=headers)


def _too_many(r, most: int) -> None:
    assert r.status_code == 429, r.text
    assert r.json()["detail"] == too_many_message(r)
    assert 0 < int(r.headers["Retry-After"]) <= most


@pytest.mark.parametrize(
    ("seconds", "sentence"),
    [
        (1, "Too many attempts. Try again in a minute."),
        (60, "Too many attempts. Try again in a minute."),
        (61, "Too many attempts. Try again in 2 minutes."),
        (15 * 60, "Too many attempts. Try again in 15 minutes."),
        (3600, "Too many attempts. Try again in 60 minutes."),
        (7200, "Too many attempts. Try again in 2 hours."),
        (7201, "Too many attempts. Try again in 3 hours."),
        (DAY, "Too many attempts. Try again in 24 hours."),
    ],
)
def test_a_429_says_how_long_to_wait(seconds: int, sentence: str) -> None:
    """Rounded up, so trying again then works (the same wait as the Retry-After header)."""
    refusal = too_many(RateLimited(seconds))
    assert refusal.detail == sentence
    assert refusal.headers == {"Retry-After": str(seconds)}


NOT_SENT = "We couldn't send the email just now. Please try again in a minute."


def _budget_spent(r, most: int) -> None:
    """A spent email budget is a quota problem, not the student's: the answer the provider's own
    refusal gets (app.api.auth.EMAIL_NOT_SENT), not "too many attempts", plus a Retry-After."""
    assert r.status_code == 503, r.text
    assert r.json()["detail"] == NOT_SENT
    assert 0 < int(r.headers["Retry-After"]) <= most


def _budget(client, per_day: int, per_ip: int | None = None) -> None:
    """The sign-in email budget a plan allows (settings.auth_emails_per_day), and one IP's share
    of it (settings.auth_emails_per_ip_per_day; None: half)."""
    settings = client.app.state.settings
    client.app.state.settings = settings.model_copy(
        update={"auth_emails_per_day": per_day, "auth_emails_per_ip_per_day": per_ip}
    )


def _sent(client) -> list[str]:
    return [m.to for m in client.app.state.mailer.outbox]


def _at_once(client, path: str, bodies: list[dict], headers: dict[str, str]) -> Counter:
    """Sends the requests together, as many phones would, and counts their status codes."""

    async def send() -> list[httpx.Response]:
        transport = httpx.ASGITransport(app=client.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
            return await asyncio.gather(
                *(ac.post(f"/auth/{path}", json=b, headers=headers) for b in bodies)
            )

    return Counter(r.status_code for r in client.portal.call(send))


# ---------- sign-up, resend, forgot password: per IP ----------


def test_a_sign_up_rush_behind_one_campus_ip_is_not_turned_away(client, clock):
    _budget(client, 1000)  # a plan sized for the rollout (the free one allows 100 a day)
    for i in range(60):  # 60 students sign up from one hostel's network in an hour (was 5)
        assert _register(client, f"s{i}@geu.ac.in").status_code == 202, i
    assert register(client, "s60@geu.ac.in")["email"] == "s60@geu.ac.in"


@pytest.mark.parametrize("path", ["resend-verification", "forgot-password"])
def test_code_emails_behind_one_campus_ip_are_limited_at_two_hundred_an_hour(client, clock, path):
    for i in range(200):  # different students, one request each (was 10 an hour)
        assert _mail(client, path, f"s{i}@geu.ac.in").status_code == 202, i
    _too_many(_mail(client, path, "s200@geu.ac.in"), 3600)
    assert (
        _mail(client, path, "s200@geu.ac.in", from_ip(client, "198.51.100.40")).status_code == 202
    )


def test_bulk_account_lookups_by_sign_up_are_limited_per_ip(client, clock):
    """ "Email already registered" says an account exists, so answers of it are limited per IP
    on their own: a student rarely gets one, a script walking roll numbers gets 20 an hour."""
    taken = [f"t{i}@geu.ac.in" for i in range(20)]
    for email in taken:
        register(client, email)  # from the test IP: sign-ups that succeed don't count
    for email in taken:
        assert _register(client, email).status_code == 409
    _too_many(_register(client, "new@geu.ac.in"), 3600)  # refused before any lookup
    assert _register(client, "new@geu.ac.in", from_ip(client, "198.51.100.41")).status_code == 202
    clock.advance(3601)
    assert _register(client, "new2@geu.ac.in").status_code == 202


def test_parallel_account_lookups_by_sign_up_cannot_pass_the_per_ip_limit(client, clock):
    """Each "already registered" answer is counted as it is given, atomically: a burst of
    sign-ups for taken addresses, sent together, gets no more answers than one at a time."""
    _budget(client, 1000)
    taken = [f"t{i}@geu.ac.in" for i in range(24)]
    for email in taken:
        register(client, email)
    bodies = [{"name": "Riya", "email": e, "password": PASSWORD} for e in taken]
    got = _at_once(client, "register", bodies, from_ip(client, "198.51.100.42"))
    assert got == {409: 20, 429: 4}


class _HeldBreachCheck:
    """Holds each sign-up at the breached-password check (after the up-front per-IP checks,
    before the account lookup) until the test opens its password's gate."""

    def __init__(self) -> None:
        self.waiting: set[str] = set()
        self.gates: dict[str, asyncio.Event] = {}

    def gate(self, password: str) -> asyncio.Event:
        return self.gates.setdefault(password, asyncio.Event())

    async def is_breached(self, password: str) -> bool:
        self.waiting.add(password)
        await self.gate(password).wait()
        return False


def test_past_the_lookup_limit_a_burst_gets_one_answer_for_every_address(client, clock):
    """Audit run-17 L1: in a burst that all passed the up-front check, only taken addresses were
    counted, so once the limit was full the taken ones got 429 and the others still got 202:
    the 429 itself said "taken", for up to REGISTER_PER_IP addresses an hour. Every address is
    now counted before its lookup (and given back if it has no account), so past the limit
    every address gets the same 429, taken or not."""
    _budget(client, 1000)
    taken = [f"t{i}@geu.ac.in" for i in range(30)]
    for email in taken:
        register(client, email)
    untaken = [f"n{i}@geu.ac.in" for i in range(10)]
    held = _HeldBreachCheck()
    client.app.state.breaches = held
    headers = from_ip(client, "198.51.100.43")
    passwords = {e: f"{PASSWORD}-{i:02d}" for i, e in enumerate(taken + untaken)}

    async def burst() -> dict[str, httpx.Response]:
        transport = httpx.ASGITransport(app=client.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
            sent = {
                e: asyncio.create_task(
                    ac.post(
                        "/auth/register",
                        json={"name": "Riya", "email": e, "password": p},
                        headers=headers,
                    )
                )
                for e, p in passwords.items()
            }
            try:
                async with asyncio.timeout(30):  # every one has passed the up-front check
                    while len(held.waiting) < len(sent):
                        await asyncio.sleep(0.01)
                for group in (taken, untaken):  # the taken addresses fill the limit first
                    for e in group:
                        held.gate(passwords[e]).set()
                    await asyncio.gather(*(sent[e] for e in group))
            finally:
                for p in passwords.values():
                    held.gate(p).set()
            return {e: await task for e, task in sent.items()}

    got = client.portal.call(burst)
    assert Counter(got[e].status_code for e in taken) == {409: 20, 429: 10}
    for e in untaken:  # no account, and the same answer as a taken address past the limit
        _too_many(got[e], 3600)


def test_an_address_looked_up_past_the_limit_gets_its_answer_taken_or_not(
    client, clock, monkeypatch
):
    """The same one at a time, for a request that passed the up-front check just before the
    limit filled (the check is skipped here): its lookup is refused alike whether or not the
    address has an account. An address without one gives its place back as soon as it is
    looked up, so sign-ups never use the limit up."""
    from app.security.rate_limit import RateLimiter

    taken = [f"t{i}@geu.ac.in" for i in range(20)]
    for email in taken:
        register(client, email)
    for email in taken[:19]:
        assert _register(client, email).status_code == 409, email

    async def passes(*_args) -> None:
        return None

    monkeypatch.setattr(RateLimiter, "check_distinct", passes)
    assert _register(client, "new0@geu.ac.in").status_code == 202  # its place given back
    assert _register(client, taken[19]).status_code == 409  # the 20th address
    _too_many(_register(client, "new1@geu.ac.in"), 3600)  # no account: the same 429
    _too_many(_register(client, "new2@geu.ac.in"), 3600)
    assert _register(client, taken[0]).status_code == 409  # counted already: a repeat tap
    clock.advance(3601)
    assert _register(client, "new1@geu.ac.in").status_code == 202


def test_a_student_tapping_create_account_again_counts_once(client, clock):
    """Imported students and yesterday's sign-ups get "already registered" and often tap again:
    the per-IP limit counts addresses, so a few confused students can't close sign-up for
    everyone else behind the same NAT."""
    taken = [f"t{i}@geu.ac.in" for i in range(7)]
    for email in taken:
        register(client, email)
    clock.advance(15 * 60 + 1)  # their own sign-ups have left REGISTER_PER_EMAIL's window
    for _ in range(3):  # each taps 3 times (REGISTER_PER_EMAIL allows 3 in 15 minutes)
        for email in taken:
            assert _register(client, email).status_code == 409, email
    # 21 answers, for 7 addresses: the next student behind the same NAT still signs up.
    assert _register(client, "new@geu.ac.in").status_code == 202


# ---------- one inbox ----------


def test_sign_up_codes_to_one_address_are_limited_from_any_ip(client, clock):
    """Email bombing: register repeats for one inbox are refused per address, not per IP."""
    for i in range(3):
        assert _register(client, EMAIL, from_ip(client, f"198.51.100.{50 + i}")).status_code == 202
    _too_many(_register(client, EMAIL, from_ip(client, "198.51.100.59")), 15 * 60)
    assert _register(client, "other@geu.ac.in").status_code == 202  # other students unaffected
    clock.advance(15 * 60 + 1)
    assert _register(client, EMAIL).status_code == 202


def test_one_ip_sends_one_inbox_at_most_ten_sign_in_emails_a_day(client, clock):
    """Each kind of email has its own 15-minute limit per address; together, one IP can have
    at most 10 a day sent to one inbox. Not 10 from every IP together: that cap anyone could
    fill (test_others_cannot_use_up_a_students_password_resets)."""
    for _ in range(3):  # 6 emails: 3 sign-up codes, 3 new codes
        assert _register(client, EMAIL).status_code == 202
        assert _mail(client, "resend-verification", EMAIL).status_code == 202
    clock.advance(15 * 60 + 1)
    for _ in range(3):
        assert _register(client, EMAIL).status_code == 202
    assert _mail(client, "resend-verification", EMAIL).status_code == 202  # the 10th
    assert _sent(client).count(EMAIL) == 10
    clock.advance(15 * 60 + 1)  # the 15-minute limits have passed; the day's hasn't
    _too_many(_mail(client, "resend-verification", EMAIL), DAY)
    _too_many(_register(client, EMAIL), DAY)
    assert _sent(client).count(EMAIL) == 10
    assert _register(client, "other@geu.ac.in").status_code == 202
    assert _register(client, EMAIL, from_ip(client, "198.51.100.61")).status_code == 202
    clock.advance(DAY)
    assert _mail(client, "resend-verification", EMAIL).status_code == 202


def test_plus_tags_share_their_inboxs_cap(client, clock):
    """tester+1@gmail.com reaches tester@gmail.com, so tagged addresses can't each get 10 emails
    to one inbox. (Sign-up refuses plus tags on the university domain; a listed test address
    keeps its aliases, so the cap is tested through those.)"""
    for i in range(10):
        assert _register(client, f"Tester+{i}@gmail.com").status_code == 202, i
    _too_many(_register(client, "tester+10@gmail.com"), DAY)
    _too_many(_register(client, "tester@gmail.com"), DAY)
    assert len(_sent(client)) == 10


def test_others_cannot_use_up_a_students_password_resets(client, clock):
    """Wrong passwords lock an account for 15 minutes and the lock offers a reset: someone on
    another network asking for resets in the student's name mustn't take the reset away."""
    register(client, EMAIL)  # 1 email, from the student's IP
    elsewhere = from_ip(client, "198.51.100.66")
    for i in range(9):  # with the sign-up code, 10 to the inbox: a cap on all IPs would be full
        if i and i % 3 == 0:
            clock.advance(15 * 60 + 1)  # FORGOT_PER_EMAIL: 3 per 15 minutes
        assert _mail(client, "forgot-password", EMAIL, elsewhere).status_code == 202, i
    clock.advance(15 * 60 + 1)
    assert _mail(client, "forgot-password", EMAIL).status_code == 202  # the student's own
    assert _sent(client).count(EMAIL) == 11
    assert _mail(client, "forgot-password", EMAIL, elsewhere).status_code == 202  # its 10th
    clock.advance(15 * 60 + 1)
    _too_many(_mail(client, "forgot-password", EMAIL, elsewhere), DAY)


# ---------- the whole service ----------


def test_sign_in_emails_have_one_budget_for_the_whole_service(client, clock):
    """The email provider's daily quota is shared with safety alerts: sign-in emails may use
    only their part of it, whoever asks. Only an email really sent uses any."""
    _budget(client, 6)
    for i in range(10):  # nobody to send to: nothing sent, nothing used
        assert _mail(client, "forgot-password", f"nobody{i}@geu.ac.in").status_code == 202
        assert _mail(client, "resend-verification", f"nobody{i}@geu.ac.in").status_code == 202
    for i in range(6):
        assert (
            _register(
                client, f"s{i}@geu.ac.in", from_ip(client, f"198.51.100.{70 + i}")
            ).status_code
            == 202
        )
    assert len(_sent(client)) == 6
    elsewhere = from_ip(client, "198.51.100.79")
    _budget_spent(_register(client, "s6@geu.ac.in", elsewhere), DAY)
    # Spent for everyone, the same answer whether or not an email would have gone out.
    _budget_spent(_mail(client, "resend-verification", "s0@geu.ac.in", elsewhere), DAY)
    _budget_spent(_mail(client, "forgot-password", "nobody0@geu.ac.in", elsewhere), DAY)
    assert len(_sent(client)) == 6
    clock.advance(DAY + 1)
    assert _register(client, "s6@geu.ac.in", elsewhere).status_code == 202


def test_one_ip_can_spend_at_most_half_the_days_budget(client, clock):
    """One address (a script, or one busy NAT) can't take the whole day's sign-in emails."""
    _budget(client, 6)
    for i in range(3):
        assert _register(client, f"s{i}@geu.ac.in").status_code == 202
    _budget_spent(_register(client, "s3@geu.ac.in"), DAY)
    assert _register(client, "s3@geu.ac.in", from_ip(client, "198.51.100.90")).status_code == 202


def test_one_ips_share_of_the_budget_can_be_set_on_its_own(client, clock, settings):
    """A hostel signing up on its Wi-Fi comes from one IP: the owner can give one IP more than
    half (AUTH_EMAILS_PER_IP_PER_DAY) on a rollout day, without a code change."""
    assert settings.auth_emails_per_ip_per_day is None  # half of auth_emails_per_day
    _budget(client, 6, per_ip=5)
    for i in range(5):
        assert _register(client, f"s{i}@geu.ac.in").status_code == 202, i
    _budget_spent(_register(client, "s5@geu.ac.in"), DAY)
    assert _register(client, "s5@geu.ac.in", from_ip(client, "198.51.100.91")).status_code == 202
    _budget_spent(_register(client, "s6@geu.ac.in", from_ip(client, "198.51.100.92")), DAY)


@pytest.mark.parametrize("path", ["register", "resend-verification", "forgot-password"])
def test_a_spent_budget_uses_none_of_the_students_tries(client, clock, path):
    """The 503 says "try again in a minute", and students do: those retries mustn't use up the
    per-address or per-IP tries, or a quota problem turns into "Too many attempts"."""
    elsewhere = from_ip(client, "198.51.100.93")
    if path == "forgot-password":
        register(client, EMAIL)  # 1 email, from this IP
    elif path == "resend-verification":
        assert _register(client, EMAIL).status_code == 202  # pending; 1 email, from this IP
    else:
        assert _register(client, "s0@geu.ac.in").status_code == 202
    _budget(client, 2)  # one per IP: this IP's is spent; another IP's isn't
    for _ in range(5):  # more than the address's 3 in 15 minutes
        r = _register(client, EMAIL) if path == "register" else _mail(client, path, EMAIL)
        _budget_spent(r, DAY)
    r = (
        _register(client, EMAIL, elsewhere)
        if path == "register"
        else _mail(client, path, EMAIL, elsewhere)
    )
    assert r.status_code == 202, r.text
    assert _sent(client)[-1] == EMAIL


def test_a_budget_spent_between_the_check_and_the_send_gets_the_same_answer(
    client, clock, monkeypatch
):
    """Two requests can both pass the up-front check with one email left; the one whose send is
    then refused is told the same as if the check had caught it, and nothing is sent."""
    from app.api import auth

    async def passes(*_args) -> None:  # the check ran before the other request's send
        return None

    _budget(client, 2)  # one per IP
    assert _register(client, "s0@geu.ac.in").status_code == 202
    monkeypatch.setattr(auth, "_check_email_budgets", passes)
    _budget_spent(_register(client, "s1@geu.ac.in"), DAY)
    assert _sent(client) == ["s0@geu.ac.in"]


def test_an_inbox_cap_reached_between_the_check_and_the_send_is_still_a_429(
    client, clock, monkeypatch
):
    from app.api import auth
    from app.security.rate_limit import Limit

    async def passes(*_args) -> None:
        return None

    monkeypatch.setattr(auth, "EMAILS_PER_INBOX", Limit(max_hits=1, window_seconds=DAY))
    assert _register(client, EMAIL).status_code == 202
    monkeypatch.setattr(auth, "_check_email_budgets", passes)
    _too_many(_mail(client, "resend-verification", EMAIL), DAY)
    assert _sent(client) == [EMAIL]


def test_an_email_the_provider_refused_uses_no_budget(client, clock):
    _budget(client, 2)  # one per IP

    class Refusing(MemoryMailer):
        async def send(self, email: Email) -> None:
            raise RuntimeError("Resend answered 429: daily_quota_exceeded")

    kept = client.app.state.mailer
    client.app.state.mailer = Refusing()
    r = _register(client, EMAIL)
    assert r.status_code == 503  # unchanged: "We couldn't send the email just now."
    client.app.state.mailer = kept
    assert _register(client, EMAIL).status_code == 202
    assert _sent(client) == [EMAIL]


def test_the_sign_in_email_budget_defaults_to_part_of_resends_free_quota(settings):
    # https://resend.com/docs/knowledge-base/account-quotas-and-limits: 100 a day on the free
    # plan; 20 stay for alerts to emergency contacts and wardens, and the error digest.
    assert settings.auth_emails_per_day == 80


# ---------- codes and links typed in ----------


def test_code_typos_behind_one_campus_ip_do_not_block_sign_ups(client, clock):
    assert _register(client, EMAIL).status_code == 202
    for i in range(199):  # 199 mistyped codes from one network in an hour (was 20)
        r = client.post("/auth/verify-email", json={"email": f"s{i}@geu.ac.in", "code": "000000"})
        assert r.status_code == 400, i
    code = last_code(client, EMAIL)
    r = client.post("/auth/verify-email", json={"email": EMAIL, "code": code})
    assert r.status_code == 200, r.text
    bad = {"email": "x@geu.ac.in", "code": "000000"}
    assert client.post("/auth/verify-email", json=bad).status_code == 400  # the 200th
    _too_many(client.post("/auth/verify-email", json=bad), 3600)


def test_wrong_sign_up_passwords_count_like_wrong_codes(client, clock, monkeypatch):
    monkeypatch.setattr(auth, "VERIFY_FAILURES_PER_IP", Limit(max_hits=3, window_seconds=3600))
    assert _register(client, EMAIL).status_code == 202
    body = {"email": EMAIL, "code": last_code(client, EMAIL), "password": "not-my-password-17"}
    for i in range(3):
        r = client.post("/auth/verify-email", json=body)
        assert r.json()["detail"]["code"] == "signup_password_mismatch", i
    _too_many(client.post("/auth/verify-email", json={**body, "password": PASSWORD}), 3600)


def test_a_burst_of_verifies_cant_all_pass_the_per_ip_limit(client, clock, monkeypatch):
    """Every try is counted before it is checked, atomically: a burst sent at once can't all
    pass the check before any is recorded. Wrong codes in their open tries run no Argon2, with
    a password or not (audit run-18 NV2)."""
    monkeypatch.setattr(auth, "VERIFY_FAILURES_PER_IP", Limit(max_hits=3, window_seconds=3600))
    real = verification.verify_password_async
    ran = 0

    async def counted(*args):
        nonlocal ran
        ran += 1
        return await real(*args)

    monkeypatch.setattr(verification, "verify_password_async", counted)
    bodies = [
        {"email": f"s{i}@geu.ac.in", "code": "000000", "password": PASSWORD} for i in range(5)
    ]
    assert _at_once(client, "verify-email", bodies, {}) == Counter({400: 3, 429: 2})
    assert ran == 0


def test_dead_set_password_links_are_limited_at_two_hundred_an_hour_per_ip(client, clock):
    for i in range(100):  # was 20 for the two together
        token = {"token": f"no-such-link-{i:04d}-xxxxxxxxxxxx"}
        assert client.post("/auth/password-link", json=token).status_code == 404, i
        body = {**token, "password": "lantern-by-the-gate-42"}
        assert client.post("/auth/set-password", json=body).status_code == 404, i
    _too_many(client.post("/auth/password-link", json=token), 3600)
    _too_many(client.post("/auth/set-password", json=body), 3600)
