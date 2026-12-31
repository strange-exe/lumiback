"""Verification email: content, escaping, and the MIME structure actually sent."""

import asyncio
import json
from datetime import UTC, datetime
from html import escape
from types import SimpleNamespace

import httpx
import pytest
from pydantic import SecretStr

from app.email import Email, EmailRefused, ResendMailer, build_message
from app.email_templates import (
    HTML_NOTICES,
    Fix,
    account_link_email,
    call_me_email,
    contact_invite_email,
    escalation_email,
    escalation_follow_up_email,
    follower_email,
    help_contact_email,
    help_office_email,
    ist_stamp,
    late_alert_email,
    late_alert_notice,
    notice_email,
    office_notice_email,
    request_decision_email,
    request_decision_notice,
    request_waiting_email,
    running_late_office_email,
    safe_return_overdue_email,
    set_logo,
    set_reply_to,
    verification_email,
)

REQUESTED = datetime(2026, 10, 6, 17, 11, tzinfo=UTC)  # 10:41 PM IST


def make(name: str = "Riya Sharma", to: str = "riya@geu.ac.in") -> Email:
    return verification_email(to=to, name=name, code="048291", minutes=15, requested_at=REQUESTED)


def test_code_is_in_subject_and_body():
    email = make()
    assert email.subject == "048291 is your Lumiback code"  # readable from the notification
    assert "Your Lumiback verification code is 048291." in email.body
    assert "expires in 15 minutes" in email.body.lower()


def test_code_email_is_text_plus_inbox_tested_html():
    """This HTML passed the GEU Microsoft 365 inbox test (2026-10-08); text stays first."""
    email = make()
    assert email.html is not None
    assert build_message(email, "x@y.z").get_content_type() == "multipart/alternative"
    # Same words in both parts, and the traits the inbox test passed with.
    assert "048291" in email.html
    assert "Your Lumiback verification code is" in email.html
    assert "Lumiback will never ask for this code" in email.html
    for risky in ("<img", "<a ", "href=", "<style", "display:none"):
        assert risky not in email.html


def test_html_escapes_what_people_typed():
    email = make(name="<b>Riya</b> Sharma", to="riya@geu.ac.in")
    assert "<b>Riya</b>" not in (email.html or "")
    assert "&lt;b&gt;Riya&lt;/b&gt;" in (email.html or "")


def test_the_forgot_password_email_sends_a_link_and_says_nothing_changed_yet():
    email = account_link_email(
        to="riya@geu.ac.in", name="Riya", kind="forgot", link=f"{WEB}/set-password#t=abc"
    )
    assert email.subject == "Lumiback: reset your password"
    assert "Hi Riya," in email.body
    assert "expires in 1 hour" in email.body
    assert "your password stays the same" in email.body
    assert "The hostel office" not in email.body  # the student asked, not the office
    assert "https://lumiback.test/set-password#t=abc" in email.body
    # HTML since 2026-12-07 (owner skipped the inbox test), with the same words as the text part.
    assert email.html and "your password stays the same" in email.html
    assert 'href="https://lumiback.test/set-password#t=abc"' in email.html


def test_request_time_is_shown_in_ist():
    assert "10:41 PM IST, Tue 6 Oct" in make().body


def test_ist_stamp_handles_midnight_and_noon():
    assert ist_stamp(datetime(2026, 10, 5, 18, 30, tzinfo=UTC)) == "12:00 AM IST, Tue 6 Oct"
    assert ist_stamp(datetime(2026, 10, 6, 6, 30, tzinfo=UTC)) == "12:00 PM IST, Tue 6 Oct"


def test_warns_never_to_share_the_code():
    assert "never ask for this code" in make().body


def test_greets_by_first_name():
    assert make("Riya Sharma").body.startswith("Hi Riya,")


def test_blank_name_falls_back_gracefully():
    assert make("   ").body.startswith("Hi there,")


def test_no_links_in_code_email():
    """Spam filters distrust links in verification mail."""
    body = make().body
    assert "http://" not in body and "https://" not in body


def test_one_tap_selects_the_whole_code():
    """No email can run a copy button; where the client honours user-select, one tap on the
    code selects all of it (and nothing else), ready to copy."""
    cell = make().html.split("048291")[0].rsplit("<td", 1)[1]
    assert "user-select:all" in cell and "-webkit-user-select:all" in cell


def test_html_email_is_multipart_with_text_first():
    email = Email(to="a@geu.ac.in", subject="s", body="hello", html="<p>hello</p>")
    message = build_message(email, "Lumiback <no-reply@outing.example.com>")
    assert message.get_content_type() == "multipart/alternative"
    parts = [part.get_content_type() for part in message.iter_parts()]
    assert parts == ["text/plain", "text/html"]  # clients show the last part they support
    assert message["From"] == "Lumiback <no-reply@outing.example.com>"


def test_text_only_email_stays_single_part():
    message = build_message(Email(to="a@geu.ac.in", subject="s", body="hello"), "x@y.z")
    assert message.get_content_type() == "text/plain"


def _resend_mailer(handler, reply_to: str | None = None) -> ResendMailer:
    settings = SimpleNamespace(
        resend_api_key=SecretStr("re_test_key"),
        email_from="Lumiback <no-reply@example.com>",
        email_reply_to=reply_to,
    )
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return ResendMailer(settings, client=client)  # type: ignore[arg-type]


def test_resend_mailer_posts_the_email_over_https():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["auth"] = request.headers["authorization"]
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={"id": "abc"})

    asyncio.run(_resend_mailer(handler).send(make()))
    assert seen["url"] == "https://api.resend.com/emails"
    assert seen["auth"] == "Bearer re_test_key"
    assert seen["body"]["to"] == ["riya@geu.ac.in"]
    assert seen["body"]["subject"] == "048291 is your Lumiback code"
    assert "048291" in seen["body"]["text"]
    assert "048291" in seen["body"]["html"]  # the HTML version travels alongside the text


def test_resend_mailer_raises_when_resend_refuses():
    def refuse(request: httpx.Request) -> httpx.Response:
        return httpx.Response(403, json={"message": "domain not verified"})

    with pytest.raises(RuntimeError, match="403"):
        asyncio.run(_resend_mailer(refuse).send(make()))


def test_a_refusal_carries_the_status_and_never_resends_answer():
    """Resend's answer can quote the recipient, and an error's text is logged."""
    email = make()

    def refuse(request: httpx.Request) -> httpx.Response:
        return httpx.Response(422, json={"message": f"{email.to} is not allowed"})

    with pytest.raises(EmailRefused) as raised:
        asyncio.run(_resend_mailer(refuse).send(email))
    assert raised.value.status == 422
    assert str(raised.value) == "Resend answered 422"
    assert email.to not in repr(raised.value)


# ---------- logo ----------


@pytest.fixture(autouse=True)
def no_logo():
    """create_app() sets the logo for the process; these tests start without one."""
    set_logo(None)
    yield
    set_logo(None)


def test_logo_beside_the_wordmark_when_the_site_is_known():
    assert "<img" not in (make().html or "")
    set_logo("https://lumiback.test")
    html = make().html or ""
    assert html.count("<img") == 1
    # The lantern the site installs with (owner, 2026-12-01: the email logo follows the brand).
    assert 'src="https://lumiback.test/icons/lantern-192.png"' in html
    assert 'alt=""' in html and 'width="28" height="28"' in html
    assert ">Lumiback</span>" in html  # the wordmark still reads with images blocked
    assert "<img" not in make().body


# ---------- replies ----------


@pytest.fixture
def replies():
    set_reply_to("support@lumiback.test")
    yield "support@lumiback.test"
    set_reply_to(None)


def test_reply_to_header_only_when_configured():
    plain = build_message(make(), "x@y.z")
    assert plain["Reply-To"] is None
    message = build_message(make(), "x@y.z", "support@lumiback.test")
    assert message["Reply-To"] == "support@lumiback.test"


def test_resend_mailer_sends_reply_to_when_configured():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.setdefault("bodies", []).append(json.loads(request.content))
        return httpx.Response(200, json={"id": "abc"})

    asyncio.run(_resend_mailer(handler).send(make()))
    asyncio.run(_resend_mailer(handler, "support@lumiback.test").send(make()))
    first, second = seen["bodies"]
    assert "reply_to" not in first
    assert second["reply_to"] == "support@lumiback.test"


def test_emails_invite_replies_only_when_they_can_arrive(replies):
    email = make()
    assert "Reply to this email" in email.body and "Reply to this email" in (email.html or "")
    set_reply_to(None)
    email = make()
    assert "Reply to this email" not in email.body
    assert "Reply to this email" not in (email.html or "")


# ---------- notices ----------

WEB = "https://lumiback.test"
DUE = datetime(2026, 10, 9, 14, 30, tzinfo=UTC)  # 8:00 PM IST


def test_late_alert_says_when_and_where_to_answer():
    email = late_alert_email(to="riya@geu.ac.in", name="Riya Sharma", due_at=DUE, web_url=WEB)
    assert email.subject == "Lumiback: are you OK? You were due back at 8:00 PM IST"
    assert email.body.startswith("Hi Riya,")
    assert "You were due back at 8:00 PM" in email.body
    assert "Answer in the Lumiback app or at: https://lumiback.test/home" in email.body
    # Urgent + a button read as phishing to Microsoft 365: the HTML shows the address, no link.
    html = notice_email(
        late_alert_notice(to="riya@geu.ac.in", name="Riya", due_at=DUE, web_url=WEB), html=True
    ).html
    assert html and "href=" not in html and "lumiback.test/home" in html
    assert "within 10 minutes" in email.body


def test_only_inbox_tested_notices_send_html():
    """HTML_NOTICES lists the kinds that reached the GEU inbox as HTML (2026-10-09, and
    safe_return_start and safe_return_overdue at GEU and Gmail on 2026-11-06, and
    escalation_follow_up on 2026-11-21). The office, follower and help notices switched on
    2026-11-22 at the owner's request without their own inbox test, and account_forgot on
    2026-12-07 ("skip inbox test for now and assume it works")."""
    assert HTML_NOTICES == {
        "approved",
        "declined",
        "escalation",
        "escalation_follow_up",
        "safe_return_start",
        "safe_return_overdue",
        "account_invite",
        "account_reset",
        "account_forgot",
        "safe_return_back",
        "request_waiting",
        "call_me",
        "office_notice",
        "running_late_office",
        "follower",
        "help_office",
        "help_contact",
    }
    for kind in ("invite", "reset", "forgot"):
        link = account_link_email(
            to="riya@geu.ac.in", name="Riya", kind=kind, link=f"{WEB}/set-password#t=abc"
        )
        assert link.html and 'href="https://lumiback.test/set-password#t=abc"' in link.html
        assert "/set-password#t=abc" in link.body  # the text part keeps the link too
    late = late_alert_email(to="riya@geu.ac.in", name="Riya", due_at=DUE, web_url=WEB)
    assert late.html is None  # every HTML version went to Junk: the safety alert stays plain
    declined = request_decision_email(
        to="riya@geu.ac.in", name="Riya", approved=False, note=None, web_url=WEB
    )
    assert declined.html and escape("Today's outing request was declined") in declined.html
    approved = request_decision_email(
        to="riya@geu.ac.in", name="Riya", approved=True, note=None, web_url=WEB
    )
    assert approved.html and escape("Today's outing is approved") in approved.html
    assert escalation_email(to="warden@geu.ac.in", count=1, web_url=WEB).html


def _office_and_help_emails() -> dict[str, Email]:
    at = datetime(2026, 11, 22, 14, 30, tzinfo=UTC)
    return {
        "request_waiting": request_waiting_email(
            to="warden@geu.ac.in", backup=False, minutes=30, web_url=WEB
        ),
        "call_me": call_me_email(to="warden@geu.ac.in", student_id="s1", web_url=WEB),
        "office_notice": office_notice_email(
            to="riya@geu.ac.in", name="Riya", message="Come back", recall=True, web_url=WEB
        ),
        "running_late_office": running_late_office_email(
            to="warden@geu.ac.in", minutes=20, due_at=at, was=at, web_url=WEB
        ),
        "follower": follower_email(
            to="friend@gmail.com",
            student="Riya",
            heading="Riya is back",
            paragraph="Back.",
            web_url=WEB,
        ),
        "help_office": help_office_email(
            to="warden@geu.ac.in", at=at, fix=Fix(30.3, 78.0, 12), web_url=WEB
        ),
        "help_contact": help_contact_email(
            to="mum@gmail.com",
            contact_name="Asha",
            student="Riya Sharma",
            at=at,
            phone="+919876543210",
            office_phone=None,
            follower=False,
        ),
    }


@pytest.mark.parametrize("kind", list(_office_and_help_emails()))
def test_office_and_help_notices_are_html_and_urgent_ones_have_no_button(kind):
    """Switched to HTML keeping each notice's link style: urgent (alert-tone) notices show the
    address with no link, since a red alert plus a button read as phishing (late alert,
    2026-10-09)."""
    email = _office_and_help_emails()[kind]
    assert email.html, kind
    assert email.body  # the plain-text part is always there
    if kind in ("call_me", "office_notice", "help_office", "help_contact"):
        assert "<a href" not in email.html.split("Sent to")[0], kind  # no button or link
    # The text part keeps every action link.
    for url in (
        "/admin/requests",
        "/admin/people/s1",
        "/home",
        "/admin",
        "/share",
        "/admin/escalations",
    ):
        if url in email.html:
            assert url in email.body


def test_share_contact_invite_is_plain_text_with_the_agreed_words():
    """Not inbox-tested, so plain text like every kind outside HTML_NOTICES."""
    email = contact_invite_email(to="arjun@geu.ac.in", owner="Riya Sharma", web_url=WEB)
    assert email.html is None
    assert email.subject == "Lumiback: Riya Sharma invited you as a share contact"
    assert email.body.startswith("Hello,\n\nShare contacts\nRiya Sharma invited you as a share")
    assert (
        "If you accept, Riya Sharma can pick you when they share their live location. "
        "Accepting does not share your location with them."
    ) in email.body
    assert "Open share contacts: https://lumiback.test/share/contacts" in email.body
    assert (
        "Sent to arjun@geu.ac.in because Riya Sharma entered your email address in Lumiback."
    ) in email.body
    assert "—" not in email.body + email.subject


@pytest.mark.parametrize("handed_over", [False, True])
def test_follow_up_is_html_with_the_escalations_button(handed_over):
    """The inbox-tested shape (2026-11-21): the escalation email's layout, one button."""
    email = escalation_follow_up_email(to="warden@geu.ac.in", handed_over=handed_over, web_url=WEB)
    assert email.html
    assert 'href="https://lumiback.test/admin/escalations"' in email.html
    assert "Open Escalations" in email.html
    assert "/admin/escalations" in email.body  # the text part keeps the link too


OVERDUE_LINK = "https://lumiback.test/watch/abc#key=k"


def test_overdue_html_is_a_details_table_with_tappable_phone_and_link():
    email = safe_return_overdue_email(
        to="mum@example.com",
        contact_name="Asha Sharma",
        student="Riya <b>S</b>",
        due_at=DUE,
        phone="+91 98765 43210",
        link=OVERDUE_LINK,
    )
    html = email.html or ""
    assert "Riya isn&#x27;t back yet" in html and "Hi Asha," in html
    assert "Riya &lt;b&gt;S&lt;/b&gt; hasn" in html and "<b>S</b>" not in html
    assert html.count("href=") == 2  # the phone and the follow link, nothing else
    assert 'href="tel:+919876543210"' in html
    assert f'href="{escape(OVERDUE_LINK)}"' in html
    assert ">Due back<" in html and ">Phone<" in html and ">Location<" in html
    assert "background:#1f3fd1" not in html  # no button
    for risky in ("<img", "<style", "display:none"):
        assert risky not in html
    # The text part is the inbox-tested plain text: due time, number and link in sentences.
    assert "hasn't checked in yet" in email.body and "+91 98765 43210" in email.body
    assert f"See where they are: {OVERDUE_LINK}" in email.body


def test_overdue_html_without_a_phone_has_no_phone_row():
    email = safe_return_overdue_email(
        to="mum@example.com",
        contact_name=None,
        student="Riya",
        due_at=DUE,
        phone=None,
        link=OVERDUE_LINK,
    )
    html = email.html or ""
    assert "tel:" not in html and ">Phone<" not in html and html.count("href=") == 1


@pytest.mark.parametrize("link", ["button", "text"])
def test_notice_html_has_the_same_words_and_one_link(link):
    notice = request_decision_notice(
        to="riya@geu.ac.in", name="Riya", approved=False, note="<b>Exams</b>", web_url=WEB
    )
    email = notice_email(notice, html=True, link=link)
    html = email.html or ""
    for words in ("Hi Riya,", "Declined", "Today's outing request was declined"):
        assert words in email.body
        assert escape(words) in html
    assert "&lt;b&gt;Exams&lt;/b&gt;" in html and "<b>Exams</b>" not in html
    assert html.count("href=") == 1 and 'href="https://lumiback.test/home"' in html
    for risky in ("<img", "<style", "display:none"):
        assert risky not in html


def test_approval_and_decline_read_differently():
    ok = request_decision_email(
        to="r@geu.ac.in", name="Riya", approved=True, note=None, web_url=WEB
    )
    no = request_decision_email(
        to="r@geu.ac.in", name="Riya", approved=False, note=None, web_url=WEB
    )
    assert ok.subject == "Lumiback: your outing request is approved"
    assert (
        "Tap out at the gate when you leave, or log your trip in Lumiback. Your hostel's "
        "return time still applies." in ok.body
    )
    assert no.subject == "Lumiback: your outing request was declined"
    assert "note" not in no.body.lower()


def test_escalation_email_points_to_the_page_without_student_details():
    email = escalation_email(to="warden@geu.ac.in", count=2, web_url=WEB)
    assert email.subject == "Lumiback: 2 late student(s) need follow-up"
    assert "2 late students need follow-up" in email.body
    assert "https://lumiback.test/admin/escalations" in email.body
    one = escalation_email(to="warden@geu.ac.in", count=1, web_url=WEB)
    assert "1 late student needs follow-up" in one.body
    # Wardens and head wardens get it too: it mustn't call everyone an admin.
    assert "Lumiback admin" not in email.body
    assert "hostel office" in email.body
