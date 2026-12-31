"""A1 — the app refuses to start without valid secrets, and never echoes them."""

import pytest
from fastapi.testclient import TestClient

from app.config import ConfigError, load_settings
from app.main import create_app
from app.services.verification import email_allowed

STRONG = "t3st-only-" + "x7Kq9Zp2" * 5  # 50 chars, fake
VALID_ENV = {
    "DATABASE_URL": "postgresql+psycopg://u:p@localhost:5432/outing_test",
    "JWT_SECRET": STRONG,
    "CODE_PEPPER": STRONG[::-1],
    "CORS_ORIGINS": "http://localhost:3000, https://outing.example.com/",
    # A valid production setup must deliver real email.
    "EMAIL_BACKEND": "smtp",
    "SMTP_HOST": "smtp.example.com",
    "SMTP_USERNAME": "mailer",
    "SMTP_PASSWORD": "fake-smtp-password",
    "EMAIL_FROM": "Lumiback <no-reply@example.com>",
    # And real push notifications.
    "PUSH_BACKEND": "expo",
}
OPTIONAL = ["APP_ENV", "ALLOWED_EMAIL_DOMAINS", "SMTP_PORT", "BREACH_CHECK", "WEB_URL"]


@pytest.fixture
def env(monkeypatch):
    """Isolated environment: wipe related vars, set valid ones, never read backend/.env."""
    for key in [*VALID_ENV, *OPTIONAL]:
        monkeypatch.delenv(key, raising=False)
    for key, value in VALID_ENV.items():
        monkeypatch.setenv(key, value)
    return monkeypatch


def load():
    return load_settings(env_file=None)


def test_valid_env_loads(env):
    s = load()
    assert s.cors_origins == ["http://localhost:3000", "https://outing.example.com"]


def test_cors_accepts_json_list(env):
    env.setenv("CORS_ORIGINS", '["http://localhost:3000", "https://outing.example.com/"]')
    assert load().cors_origins == ["http://localhost:3000", "https://outing.example.com"]


def test_defaults_to_production(env):
    assert load().is_production


@pytest.mark.parametrize("key", ["DATABASE_URL", "JWT_SECRET", "CODE_PEPPER", "CORS_ORIGINS"])
def test_missing_required_var_refuses_to_start(env, key):
    env.delenv(key)
    with pytest.raises(ConfigError) as exc:
        load()
    assert key in str(exc.value)


@pytest.mark.parametrize("key", ["JWT_SECRET", "CODE_PEPPER"])
@pytest.mark.parametrize(
    "weak", ["", "short-secret-123", "a" * 31, "a" * 40, "changeme" * 5, "é" * 20]
)
def test_weak_secret_refuses_to_start_without_echoing_it(env, key, weak):
    env.setenv(key, weak)
    with pytest.raises(ConfigError) as exc:
        load()
    msg = str(exc.value)
    assert key in msg
    if weak:
        assert weak not in msg


def test_generated_secrets_are_never_rejected(env):
    # A false rejection blocks a production deploy, so check many real ones.
    import secrets

    for _ in range(500):
        env.setenv("JWT_SECRET", secrets.token_urlsafe(48))
        load()


@pytest.mark.parametrize(
    "url", ["sqlite:///./dev.db", "mysql://u:p@h/db", "postgresql://u:p@h/db", "not a url"]
)
def test_non_postgres_database_refuses_to_start(env, url):
    env.setenv("DATABASE_URL", url)
    with pytest.raises(ConfigError) as exc:
        load()
    assert "DATABASE_URL" in str(exc.value)
    assert "u:p" not in str(exc.value)  # credentials never echoed


@pytest.mark.parametrize(
    "origins", ["*", "[not json", "", "localhost:3000", "https://ok.com,*", "https://a.com/path"]
)
def test_wildcard_or_malformed_cors_refuses_to_start(env, origins):
    env.setenv("CORS_ORIGINS", origins)
    with pytest.raises(ConfigError) as exc:
        load()
    assert "CORS_ORIGINS" in str(exc.value)


def test_cors_allows_only_listed_origins(env):
    client = TestClient(create_app(load()))
    ok = client.get("/health", headers={"Origin": "http://localhost:3000"})
    bad = client.get("/health", headers={"Origin": "https://evil.example"})
    # No lifespan here (no database), so /health answers 503; only the CORS headers matter.
    assert ok.headers.get("access-control-allow-origin") == "http://localhost:3000"
    assert "access-control-allow-origin" not in bad.headers


def test_docs_hidden_in_production(env):
    assert TestClient(create_app(load())).get("/docs").status_code == 404
    env.setenv("APP_ENV", "development")
    assert TestClient(create_app(load())).get("/docs").status_code == 200


# ---------- email delivery and allowed domains ----------


def test_console_email_is_refused_in_production(env):
    env.setenv("EMAIL_BACKEND", "console")
    with pytest.raises(ConfigError) as exc:
        load()
    assert "EMAIL_BACKEND=console" in str(exc.value)
    env.setenv("APP_ENV", "development")
    assert load().email_backend == "console"


@pytest.mark.parametrize("unset", [False, True])
def test_log_only_push_is_refused_in_production(env, unset):
    """ "log" sends nothing, and it is the default: a production server that lost the setting
    would otherwise drop every notice without an error."""
    if unset:
        env.delenv("PUSH_BACKEND")
    else:
        env.setenv("PUSH_BACKEND", "log")
    with pytest.raises(ConfigError) as exc:
        load()
    assert "PUSH_BACKEND=log" in str(exc.value)
    env.setenv("APP_ENV", "development")
    assert load().push_backend == "log"


def test_switching_the_breached_password_check_off_is_refused_in_production(env):
    """BREACH_CHECK=off is for offline local test servers, never for real sign-ups."""
    assert load().breach_check == "hibp"
    env.setenv("BREACH_CHECK", "off")
    with pytest.raises(ConfigError) as exc:
        load()
    assert "BREACH_CHECK=off" in str(exc.value)
    env.setenv("APP_ENV", "development")  # as scripts/e2e_server.py sets it
    assert load().breach_check == "off"


def test_a_plain_http_website_is_refused_in_production(env):
    """WEB_URL builds the announcement banner's URL (a picture phones fetch), the links in
    every email and the gate QR codes: production serves it over https only."""
    env.setenv("WEB_URL", "http://lumiback.example.com")
    with pytest.raises(ConfigError) as exc:
        load()
    assert "WEB_URL" in str(exc.value)
    env.setenv("WEB_URL", "https://lumiback.example.com")
    assert load().web_url == "https://lumiback.example.com"
    env.setenv("WEB_URL", "http://localhost:3000")  # local servers (scripts/e2e_server.py)
    env.setenv("APP_ENV", "development")
    assert load().web_url == "http://localhost:3000"


@pytest.mark.parametrize("key", ["SMTP_HOST", "SMTP_USERNAME", "SMTP_PASSWORD", "EMAIL_FROM"])
def test_smtp_requires_all_settings(env, key):
    env.delenv(key)
    with pytest.raises(ConfigError) as exc:
        load()
    assert key in str(exc.value)
    assert "fake-smtp-password" not in str(exc.value)


def test_university_domain_is_the_default(env):
    assert load().allowed_email_domains == ["geu.ac.in"]


def test_allowed_domains_are_normalized(env):
    env.setenv("ALLOWED_EMAIL_DOMAINS", "@GEU.ac.in, example.com")
    assert load().allowed_email_domains == ["geu.ac.in", "example.com"]


def test_no_test_emails_by_default(env):
    assert load().allowed_test_emails == []


def test_test_emails_are_normalized(env):
    env.setenv("ALLOWED_TEST_EMAILS", " Riya@Gmail.com ,kabir@outlook.com,")
    assert load().allowed_test_emails == ["riya@gmail.com", "kabir@outlook.com"]


@pytest.mark.parametrize(
    "emails", ["gmail.com", "@gmail.com", "riya@", "riya@gmail", "riya+x@gmail.com", "a@b@c.com"]
)
def test_malformed_test_emails_refused(env, emails):
    env.setenv("ALLOWED_TEST_EMAILS", emails)
    with pytest.raises(ConfigError) as exc:
        load()
    assert "ALLOWED_TEST_EMAILS" in str(exc.value)


@pytest.mark.parametrize(
    ("email", "allowed"),
    [
        ("anyone@geu.ac.in", True),  # the university domain is untouched
        ("riya@gmail.com", True),
        ("RIYA@gmail.com", True),
        ("riya+test1@gmail.com", True),  # plus alias of a listed address
        ("riya+a+b@gmail.com", True),
        ("other@gmail.com", False),  # listing one address does not open the domain
        ("riya@gmail.com.evil.com", False),
        ("riya@googlemail.com", False),
        ("xriya@gmail.com", False),
        ("riyatest1@gmail.com", False),
    ],
)
def test_test_emails_admit_only_listed_inboxes(env, email, allowed):
    env.setenv("ALLOWED_TEST_EMAILS", "riya@gmail.com")
    assert email_allowed(email, load()) is allowed


@pytest.mark.parametrize("domains", ["", "geu", "someone@geu.ac.in", "geu.ac.in/x"])
def test_malformed_domains_refused(env, domains):
    env.setenv("ALLOWED_EMAIL_DOMAINS", domains)
    with pytest.raises(ConfigError) as exc:
        load()
    assert "ALLOWED_EMAIL_DOMAINS" in str(exc.value)


@pytest.mark.parametrize("blank", ["", "   "])
def test_blank_reply_to_means_unset(env, blank):
    env.setenv("EMAIL_REPLY_TO", blank)  # left empty in the host's dashboard
    assert load().email_reply_to is None


def test_reply_to_is_still_checked(env):
    env.setenv("EMAIL_REPLY_TO", "support@lumiback.test")
    assert load().email_reply_to == "support@lumiback.test"
    env.setenv("EMAIL_REPLY_TO", "not an address")
    with pytest.raises(ConfigError) as exc:
        load()
    assert "EMAIL_REPLY_TO" in str(exc.value)
