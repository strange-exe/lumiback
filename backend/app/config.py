"""Application settings.

Rules (PLAN.md §4.2):
- Required secrets have NO defaults. Missing or weak -> the process refuses to start.
- Error messages name the variable and the reason, never its value.
- APP_ENV defaults to production (fail closed).
"""

import json
import re
from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, ValidationError, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

MIN_SECRET_BYTES = 32
# token_urlsafe(48) yields ~40 distinct chars; this only catches "changeme"*5 / "a"*40.
MIN_DISTINCT_CHARS = 10
ALLOWED_DB_SCHEMES = {"postgresql+psycopg"}


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    database_url: SecretStr
    jwt_secret: SecretStr
    code_pepper: SecretStr
    cors_origins: Annotated[list[str], NoDecode]
    # The public web app: gate QR codes point here so a phone camera opens a helpful page.
    web_url: str = Field(default="https://lumiback.abhinesh.codes", pattern=r"^https?://[^/\s]+$")
    app_env: Literal["development", "production"] = "production"

    # Only addresses at these domains may register (and be invited as contacts).
    allowed_email_domains: Annotated[list[str], NoDecode] = ["geu.ac.in"]
    # Individual outside addresses allowed for testing (comma-separated), e.g. a developer's
    # Gmail. Each also admits its plus aliases (you+test1@gmail.com), so one inbox gives many
    # test accounts without opening the whole domain.
    allowed_test_emails: Annotated[list[str], NoDecode] = []

    # "console" logs emails instead of sending them: development only. "resend" sends over
    # HTTPS (works where SMTP ports are blocked, e.g. Render's free plan); "smtp" anywhere else.
    email_backend: Literal["console", "smtp", "resend"] = "console"
    resend_api_key: SecretStr | None = None
    # Push notifications: "expo" sends through Expo's push service; "log" only logs them:
    # development only, refused in production like the console mailer (below).
    push_backend: Literal["expo", "log"] = "log"
    # Optional: only needed if "enhanced push security" is turned on in the Expo project.
    expo_access_token: SecretStr | None = None
    # New passwords are checked against Have I Been Pwned (only a 5-character hash prefix is
    # sent; fails open if the API is down). "off" keeps tests and offline e2e runs local.
    breach_check: Literal["hibp", "off"] = "hibp"
    smtp_host: str | None = None
    smtp_port: int = 587  # 587 = STARTTLS, 465 = implicit TLS
    smtp_username: str | None = None
    smtp_password: SecretStr | None = None
    email_from: str | None = None
    # Where replies go (e.g. support@lumiback.abhinesh.codes, forwarded by Cloudflare Email
    # Routing). Unset: no Reply-To, and no email invites a reply.
    email_reply_to: str | None = Field(default=None, pattern=r"^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$")
    # How many sign-in emails (sign-up codes, new codes, password resets and the set-up links
    # Forgot password sends) the public auth endpoints may send in any 24 hours, from everyone
    # together; the outbox's "your password was changed" emails count here too. The provider's
    # quota is shared with safety alerts and the error digest, which this leaves room for:
    # Resend's free plan sends 100 a day
    # (https://resend.com/docs/knowledge-base/account-quotas-and-limits). Raise it with the plan.
    auth_emails_per_day: int = Field(default=80, ge=2, le=1_000_000)
    # How many of those one IP may use in any 24 hours. Unset: half of auth_emails_per_day. A
    # hostel signing up together on its Wi-Fi is one IP: raise it for a rollout day.
    auth_emails_per_ip_per_day: int | None = Field(default=None, ge=1, le=1_000_000)
    # How many notices (share started, contact invites and the like, emailed to people without
    # the app) the outbox may email in any 24 hours, from everyone together. Safety email
    # (escalations, Help, urgent alerts) is never counted. With the 80 above this keeps 10 of
    # Resend's free 100 a day for safety email and the digest. Raise it with the plan.
    notice_emails_per_day: int = Field(default=10, ge=1, le=1_000_000)
    # Where the daily error digest goes (services/error_reports.py). Unset: no digest; the
    # reports are still kept 30 days for the developer's Errors page.
    error_digest_email: str | None = Field(
        default=None, pattern=r"^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$"
    )

    # How long a share tab that said it was closing has to say it stayed (the student cancelled
    # "Leave site?") before its share ends (services/leaving.py). E2E runs set a few seconds.
    tab_leave_grace_seconds: float = Field(default=30.0, gt=0, le=300)

    # Shared with the web server, which sends the visitor's IP in X-Client-IP alongside this
    # secret. Without it, a header any caller can set would decide who gets rate-limited.
    internal_api_secret: SecretStr | None = None
    # Reverse proxies in front of this API that APPEND the caller's address to X-Forwarded-For
    # (Render: 1). Only entries they appended are trusted; anything further left is client-made.
    proxy_hops: int = Field(default=0, ge=0, le=3)

    # The deployed commit, for the developer's status panel (GET /meta/status). Render sets it
    # on every deploy (https://render.com/docs/environment-variables); unset elsewhere.
    render_git_commit: str | None = None

    @field_validator("render_git_commit", mode="before")
    @classmethod
    def _commit_sha(cls, v: object) -> str | None:
        # A hex SHA or nothing: the panel never repeats an arbitrary environment value.
        if not isinstance(v, str) or not re.fullmatch(r"[0-9a-f]{7,40}", v.strip().lower()):
            return None
        return v.strip().lower()

    @field_validator("email_reply_to", "error_digest_email", mode="before")
    @classmethod
    def _blank_reply_to(cls, v: object) -> object:
        # EMAIL_REPLY_TO= (left empty in a dashboard) means unset, not a broken address.
        return None if isinstance(v, str) and not v.strip() else v

    @field_validator("allowed_email_domains", mode="before")
    @classmethod
    def _parse_domains(cls, v: object) -> list[str]:
        items = v if isinstance(v, list) else str(v).split(",")
        domains = [str(d).strip().lower().lstrip("@") for d in items if str(d).strip()]
        if not domains:
            raise ValueError("at least one domain is required")
        for d in domains:
            if "." not in d or "@" in d or "/" in d or " " in d:
                raise ValueError(f"'{d}' is not a domain like geu.ac.in")
        return domains

    @field_validator("allowed_test_emails", mode="before")
    @classmethod
    def _parse_test_emails(cls, v: object) -> list[str]:
        items = v if isinstance(v, list) else str(v).split(",")
        emails = [str(e).strip().lower() for e in items if str(e).strip()]
        for e in emails:
            local, at, domain = e.partition("@")
            plain = at and local and "+" not in local and " " not in e
            if not plain or "@" in domain or "." not in domain:
                raise ValueError(f"'{e}' is not a plain address like you@gmail.com")
        return emails

    @model_validator(mode="after")
    def _email_delivery(self) -> "Settings":
        if self.email_backend == "console" and self.app_env == "production":
            raise ValueError("EMAIL_BACKEND=console is not allowed in production; configure SMTP")
        if self.breach_check == "off" and self.app_env == "production":
            # Only offline local test servers (scripts/e2e_server.py, APP_ENV=development).
            raise ValueError("BREACH_CHECK=off is not allowed in production")
        if self.push_backend == "log" and self.app_env == "production":
            # "log" accepts every push and sends none: notices would vanish without an error,
            # and an announcement would report phones it never reached.
            raise ValueError("PUSH_BACKEND=log is not allowed in production; set PUSH_BACKEND=expo")
        if not self.web_url.startswith("https://") and self.app_env == "production":
            # It builds the announcement banner's URL (a picture phones fetch), every email's
            # links and the gate QR codes.
            raise ValueError("WEB_URL must be https:// in production")
        if self.email_backend == "smtp":
            missing = [
                name.upper()
                for name in ("smtp_host", "smtp_username", "smtp_password", "email_from")
                if not getattr(self, name)
            ]
            if missing:
                raise ValueError(f"EMAIL_BACKEND=smtp requires {', '.join(missing)}")
        if self.email_backend == "resend":
            missing = [n.upper() for n in ("resend_api_key", "email_from") if not getattr(self, n)]
            if missing:
                raise ValueError(f"EMAIL_BACKEND=resend requires {', '.join(missing)}")
        return self

    @field_validator("jwt_secret", "code_pepper", "internal_api_secret")
    @classmethod
    def _strong_secret(cls, v: SecretStr | None) -> SecretStr | None:
        # Messages describe the problem only; the value must never appear in them.
        if v is None:  # only internal_api_secret is optional
            return v
        raw = v.get_secret_value()
        if len(raw.encode("utf-8")) < MIN_SECRET_BYTES:
            raise ValueError(f"must be at least {MIN_SECRET_BYTES} bytes")
        if len(set(raw)) < MIN_DISTINCT_CHARS:
            raise ValueError("looks like a placeholder (too few distinct characters)")
        return v

    @field_validator("database_url")
    @classmethod
    def _postgres_only(cls, v: SecretStr) -> SecretStr:
        # No silent fallback to SQLite or another engine.
        scheme = urlsplit(v.get_secret_value()).scheme
        if scheme not in ALLOWED_DB_SCHEMES:
            raise ValueError(f"scheme must be one of {sorted(ALLOWED_DB_SCHEMES)}, got '{scheme}'")
        return v

    @field_validator("cors_origins", mode="before")
    @classmethod
    def _parse_origins(cls, v: object) -> list[str]:
        # Accept "a, b" or a JSON list '["a", "b"]'.
        raw = v.strip() if isinstance(v, str) else v
        if isinstance(raw, str) and raw.startswith("["):
            try:
                raw = json.loads(raw)
            except json.JSONDecodeError:
                raise ValueError("looks like a JSON list but is not valid JSON") from None
        items = raw if isinstance(raw, list) else str(raw).split(",")
        origins = [str(o).strip().rstrip("/") for o in items if str(o).strip()]
        if not origins:
            raise ValueError("at least one origin is required")
        for o in origins:
            parts = urlsplit(o)
            if o == "*" or parts.scheme not in {"http", "https"} or not parts.netloc or parts.path:
                raise ValueError(f"'{o}' is not an explicit origin like https://example.com")
        return origins

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"


LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


class TestDbSettings(BaseSettings):
    """TEST_DATABASE_URL for tests and `alembic -x db=test`. Tests DROP and recreate its schema,
    so it must point at a local database whose name ends in `_test` — never Supabase."""

    __test__ = False  # not a pytest test class
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    test_database_url: SecretStr

    @field_validator("test_database_url")
    @classmethod
    def _local_test_db_only(cls, v: SecretStr) -> SecretStr:
        parts = urlsplit(v.get_secret_value())
        if parts.scheme not in ALLOWED_DB_SCHEMES:
            raise ValueError(f"scheme must be one of {sorted(ALLOWED_DB_SCHEMES)}")
        if parts.hostname not in LOCAL_HOSTS:
            raise ValueError("must point at a local database (localhost)")
        if not parts.path.rstrip("/").endswith("_test"):
            raise ValueError("database name must end with '_test'")
        return v


class ConfigError(SystemExit):
    """Raised at startup when settings are invalid. Exits the process with a clear message."""


def load_settings(env_file: str | None = ".env") -> Settings:
    try:
        return Settings(_env_file=env_file)  # type: ignore[call-arg]
    except ValidationError as e:
        # Rebuild the message ourselves: pydantic's default text includes input values,
        # which would print secrets into logs.
        lines = [
            f"  - {'.'.join(str(p) for p in err['loc']).upper() or 'SETTINGS'}: {err['msg']}"
            for err in e.errors(include_input=False, include_url=False, include_context=False)
        ]
        raise ConfigError("Refusing to start: invalid configuration\n" + "\n".join(lines)) from None
