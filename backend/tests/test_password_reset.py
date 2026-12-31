"""Forgot password: an emailed one-time link, a new password, everyone signed out, nothing leaked.

Since 2026-12-04 (owner: "go ahead with the reset link") the email carries a link, not a 6-digit
code (audit run-19: anyone who knew an address could use up its code's tries)."""

import re

from sqlalchemy import text

from app.jobs.expiry import sweep
from tests.helpers import PASSWORD, login, register, signup

NEW_PASSWORD = "lantern-by-the-gate-42"


def mails_to(client, email: str) -> list:
    return [m for m in client.app.state.mailer.outbox if m.to == email]


def reset_token(client, email: str) -> str:
    """The token of the newest reset link emailed to this address."""
    sent = mails_to(client, email)
    assert sent, f"no email to {email}"
    match = re.search(r"/set-password#t=([A-Za-z0-9_-]+)", sent[-1].body)
    assert match, sent[-1].body
    return match.group(1)


def forgot(client, email: str):
    return client.post("/auth/forgot-password", json={"email": email})


def reset(client, token: str, password: str = NEW_PASSWORD):
    return client.post("/auth/set-password", json={"token": token, "password": password})


def test_reset_sets_a_new_password_and_signs_out_everywhere(client):
    register(client, "riya@example.com", "Riya Sharma")
    old_session = login(client, "riya@example.com")
    sent_before = len(client.app.state.mailer.outbox)

    assert forgot(client, "Riya@Example.com").status_code == 202
    assert len(client.app.state.mailer.outbox) == sent_before + 1
    mail = mails_to(client, "riya@example.com")[-1]
    assert mail.subject == "Lumiback: reset your password"
    assert "Hi Riya," in mail.body
    assert "expires in 1 hour" in mail.body
    assert not re.search(r"\b\d{6}\b", mail.body)  # no code any more

    token = reset_token(client, "riya@example.com")
    info = client.post("/auth/password-link", json={"token": token})
    assert info.status_code == 200
    assert info.json() == {"name": "Riya Sharma", "email": "riya@example.com", "invite": False}
    r = reset(client, token)
    assert r.status_code == 200 and r.json() == {"email": "riya@example.com"}
    assert (
        client.post(
            "/auth/login", json={"email": "riya@example.com", "password": PASSWORD}
        ).status_code
        == 401
    )
    assert login(client, "riya@example.com", NEW_PASSWORD)["access_token"]
    refreshed = client.post("/auth/refresh", json={"refresh_token": old_session["refresh_token"]})
    assert refreshed.status_code == 401  # the old device was signed out


def test_a_used_link_emails_a_password_changed_notice(client):
    """Whoever reset it, the account's inbox hears that the password changed, and what to do
    if it wasn't them."""
    register(client, "riya@example.com", "Riya Sharma")
    forgot(client, "riya@example.com")
    assert reset(client, reset_token(client, "riya@example.com")).status_code == 200
    [notice] = [
        m
        for m in mails_to(client, "riya@example.com")
        if m.subject == "Lumiback: your password was changed"
    ]
    assert "Hi Riya," in notice.body
    assert "IST" in notice.body
    assert "Forgot password" in notice.body
    assert NEW_PASSWORD not in notice.body
    assert "/set-password#t=" not in notice.body  # no link that could be used again


def test_asking_for_a_link_changes_nothing_until_it_is_used(client):
    """Anyone may ask for a link in a student's name: the password and every sign-in stay as
    they were (unlike an admin reset), so asking can't lock the student out."""
    register(client, "riya@example.com", "Riya")
    session = login(client, "riya@example.com")
    assert forgot(client, "riya@example.com").status_code == 202
    assert login(client, "riya@example.com")["access_token"]  # the old password still works
    refreshed = client.post("/auth/refresh", json={"refresh_token": session["refresh_token"]})
    assert refreshed.status_code == 200


def test_wrong_tokens_cannot_use_up_a_students_link(client):
    """The run-19 finding: wrong guesses used up a reset code. A link has no try count, and
    its 256-bit token can't be guessed, so wrong tokens leave the real one working."""
    signup(client, "riya@example.com", "Riya")
    forgot(client, "riya@example.com")
    token = reset_token(client, "riya@example.com")
    wrong = ("A" if token[0] != "A" else "B") + token[1:]
    for _ in range(20):
        assert reset(client, wrong).status_code == 404
    assert reset(client, token).status_code == 200


def test_the_old_code_endpoint_tells_an_old_app_to_use_the_link(client):
    """Apps without the 1.25.3 update still show the code screen: whatever they send, they get
    a message they can show, pointing at the link (not a bare "Not Found")."""
    signup(client, "riya@example.com", "Riya")
    r = client.post(
        "/auth/reset-password",
        json={"email": "riya@example.com", "code": "123456", "password": NEW_PASSWORD},
    )
    assert r.status_code == 410
    assert r.json()["detail"] == (
        "Password reset now uses a link: open the link in the email we sent you"
    )
    assert client.post("/auth/reset-password", content=b"junk").status_code == 410
    assert login(client, "riya@example.com")["access_token"]  # nothing changed


def test_a_link_never_goes_to_an_address_the_account_just_left(client, db, monkeypatch):
    """Review 2026-12-05: an admin changing the account's email while a Forgot request was
    between reading the account and saving its link let the old inbox get a working link to
    the account (the admin's edit deletes links first, then the request's upsert landed).
    The request locks the account and reads it again first, so it sees the new address."""
    from app.api import auth as auth_api

    signup(client, "riya@example.com", "Riya")
    real_lock = auth_api.refresh_tokens.lock_user

    async def edit_lands_first(session, user_id):
        db.execute(
            text("UPDATE users SET email = 'riya.new@example.com' WHERE id = :u"), {"u": user_id}
        )
        db.commit()
        await real_lock(session, user_id)

    monkeypatch.setattr(auth_api.refresh_tokens, "lock_user", edit_lands_first)
    sent_before = len(client.app.state.mailer.outbox)
    assert forgot(client, "riya@example.com").status_code == 202  # the same answer
    assert len(client.app.state.mailer.outbox) == sent_before
    assert db.execute(text("SELECT count(*) FROM account_links")).scalar_one() == 0


def test_a_refused_email_leaves_the_emailed_link_working(client, monkeypatch):
    """Audit run-20: the email budget used to be counted only after the new link was saved, so
    a request that lost the last budget slot to another one (sent at the same moment) was
    refused with its link never emailed, yet it had replaced the link the student held."""
    from app.api import auth as auth_api
    from app.security.rate_limit import Limit

    # Two: the sign-up code, then the first link.
    monkeypatch.setattr(auth_api, "EMAILS_PER_INBOX", Limit(max_hits=2, window_seconds=86400))
    signup(client, "riya@example.com", "Riya")
    assert forgot(client, "riya@example.com").status_code == 202
    held = reset_token(client, "riya@example.com")

    async def passes(*_args):  # as if the slot went to a request at the same moment
        return None

    monkeypatch.setattr(auth_api, "_check_email_budgets", passes)
    assert forgot(client, "riya@example.com").status_code == 429
    assert reset(client, held).status_code == 200


def test_a_failed_send_leaves_the_emailed_link_working(client, monkeypatch):
    """The mail provider failing (503) must not cost the student the link they already have."""
    signup(client, "riya@example.com", "Riya")
    assert forgot(client, "riya@example.com").status_code == 202
    held = reset_token(client, "riya@example.com")
    mailer = client.app.state.mailer

    async def down(_email):
        raise OSError("provider down")

    monkeypatch.setattr(mailer, "send", down)
    assert forgot(client, "riya@example.com").status_code == 503
    monkeypatch.undo()
    assert reset(client, held).status_code == 200


def test_a_failed_link_email_logs_no_address_or_provider_answer(client, monkeypatch, caplog):
    signup(client, "riya@example.com", "Riya")

    async def refuse(email):
        raise RuntimeError(f"Resend answered 422: {email.to} is not allowed")

    monkeypatch.setattr(client.app.state.mailer, "send", refuse)
    assert forgot(client, "riya@example.com").status_code == 503
    assert "could not send a set-password link (RuntimeError)" in caplog.text
    assert "riya@example.com" not in caplog.text and "Resend answered" not in caplog.text


def test_a_link_emailed_while_the_address_changed_is_never_saved(client, db, monkeypatch):
    """The link is saved only after its email went out, and only if the account still has
    that address: an admin's change while the email was on its way wins."""
    signup(client, "riya@example.com", "Riya")
    assert forgot(client, "riya@example.com").status_code == 202
    held = reset_token(client, "riya@example.com")
    mailer = client.app.state.mailer
    real_send = mailer.send

    async def change_lands_meanwhile(email):
        await real_send(email)
        db.execute(text("UPDATE users SET email = 'riya.new@example.com'"))
        db.commit()

    monkeypatch.setattr(mailer, "send", change_lands_meanwhile)
    assert forgot(client, "riya@example.com").status_code == 202
    monkeypatch.undo()
    late = reset_token(client, "riya@example.com")
    assert late != held
    assert reset(client, late).status_code == 404  # emailed, never saved
    assert reset(client, held).status_code == 200


def test_forgot_keeps_an_admin_resets_link_kind_for_an_account_with_no_password(client, db):
    """After an admin reset the old password no longer works. A Forgot request (anyone's) then
    replaces the office's link with one that still says so and lasts as long, not a 1-hour
    link saying the password stays the same."""
    from tests.helpers import auth_header, make_admin

    signup(client, "riya@geu.ac.in", "Riya")
    signup(client, "office@geu.ac.in", "Office")
    make_admin(db, "office@geu.ac.in")
    admin = auth_header(login(client, "office@geu.ac.in"))
    uid = client.get("/admin/users", params={"q": "riya"}, headers=admin).json()[0]["id"]
    assert client.post(f"/admin/users/{uid}/password-link", headers=admin).status_code == 200

    assert forgot(client, "riya@geu.ac.in").status_code == 202
    mail = mails_to(client, "riya@geu.ac.in")[-1]
    assert mail.subject == "Lumiback: choose a new password" and "24 hours" in mail.body
    purpose, hours = db.execute(
        text(
            "SELECT purpose, extract(epoch FROM expires_at - created_at) / 3600 FROM account_links"
        )
    ).one()
    assert (purpose, round(hours)) == ("reset", 24)
    assert reset(client, reset_token(client, "riya@geu.ac.in")).status_code == 200


def test_unknown_and_unverified_emails_look_the_same_and_get_nothing(client):
    register(client, "pending@example.com", "Pending", verified=False)
    sent_before = len(client.app.state.mailer.outbox)
    for email in ("nobody@example.com", "pending@example.com"):
        assert forgot(client, email).status_code == 202
    assert len(client.app.state.mailer.outbox) == sent_before


def test_a_link_is_single_use(client):
    signup(client, "riya@example.com", "Riya")
    forgot(client, "riya@example.com")
    token = reset_token(client, "riya@example.com")
    assert reset(client, token).status_code == 200
    assert reset(client, token, "another-fine-passphrase").status_code == 404


def test_a_newer_request_replaces_the_older_link(client, db):
    signup(client, "riya@example.com", "Riya")
    forgot(client, "riya@example.com")
    first = reset_token(client, "riya@example.com")
    forgot(client, "riya@example.com")
    second = reset_token(client, "riya@example.com")
    assert first != second
    assert reset(client, first).status_code == 404
    assert reset(client, second).status_code == 200
    assert db.execute(text("SELECT count(*) FROM account_links")).scalar_one() == 0


def test_the_link_lasts_one_hour(client, db):
    signup(client, "riya@example.com", "Riya")
    forgot(client, "riya@example.com")
    token = reset_token(client, "riya@example.com")
    purpose, minutes = db.execute(
        text("SELECT purpose, extract(epoch FROM expires_at - created_at) / 60 FROM account_links")
    ).one()
    assert purpose == "forgot"
    assert round(minutes) == 60
    db.execute(
        text(
            "UPDATE account_links SET created_at = now() - interval '2 hours', "
            "expires_at = now() - interval '1 minute'"
        )
    )
    db.commit()
    assert reset(client, token).status_code == 404


def test_a_weak_password_is_refused_without_using_up_the_link(client):
    signup(client, "riya@example.com", "Riya Sharma")
    forgot(client, "riya@example.com")
    token = reset_token(client, "riya@example.com")
    weak = reset(client, token, "password123")
    assert weak.status_code == 422
    assert weak.json()["detail"].startswith("Password ")
    assert reset(client, token, "riya-sharma-rocks").status_code == 422
    assert reset(client, token).status_code == 200


def test_reset_lifts_a_login_lockout(client):
    signup(client, "riya@example.com", "Riya")
    for _ in range(5):
        client.post(
            "/auth/login", json={"email": "riya@example.com", "password": "wrong-guess-here"}
        )
    assert (
        client.post(
            "/auth/login", json={"email": "riya@example.com", "password": PASSWORD}
        ).status_code
        == 429
    )
    forgot(client, "riya@example.com")
    assert reset(client, reset_token(client, "riya@example.com")).status_code == 200
    assert login(client, "riya@example.com", NEW_PASSWORD)["access_token"]


def test_requests_are_rate_limited_per_email(client):
    signup(client, "riya@example.com", "Riya")
    for _ in range(3):
        assert forgot(client, "riya@example.com").status_code == 202
    assert forgot(client, "riya@example.com").status_code == 429


def test_the_sweep_deletes_expired_links(client, db):
    signup(client, "riya@example.com", "Riya")
    forgot(client, "riya@example.com")
    db.execute(
        text(
            "UPDATE account_links SET created_at = now() - interval '2 hours', "
            "expires_at = now() - interval '1 minute'"
        )
    )
    db.commit()
    client.portal.call(sweep, client.app.state.sessionmaker, client.app.state.hub)
    assert db.execute(text("SELECT count(*) FROM account_links")).scalar_one() == 0
