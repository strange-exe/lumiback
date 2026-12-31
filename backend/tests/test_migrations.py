import pytest
from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import inspect, select, text

from app.models import Base, User
from app.services.admin import _anyone_matching, name_or_roll
from tests.conftest import alembic_config


def test_upgrade_creates_every_model_table(migrated_engine):
    tables = set(inspect(migrated_engine).get_table_names())
    assert set(Base.metadata.tables) <= tables


def test_models_and_migrations_do_not_drift(migrated_engine):
    with migrated_engine.connect() as conn:
        diff = compare_metadata(MigrationContext.configure(conn), Base.metadata)
    assert diff == [], f"models differ from migrations; generate a new revision: {diff}"


def test_row_level_security_enabled_on_every_table(migrated_engine):
    # Supabase's Data API must never be able to read our tables (deny-all: RLS on, no policies).
    with migrated_engine.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT c.relname, c.relrowsecurity, "
                "(SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) "
                "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
                "WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'alembic_version'"
            )
        ).all()
    assert {name for name, _, _ in rows} == set(Base.metadata.tables)
    assert [name for name, rls, _ in rows if not rls] == []
    assert [name for name, _, policies in rows if policies] == []


def test_downgrade_to_base_and_back(migrated_engine, test_db_url):
    cfg = alembic_config(test_db_url)
    command.downgrade(cfg, "base")
    assert set(inspect(migrated_engine).get_table_names()) <= {"alembic_version"}
    command.upgrade(cfg, "head")
    assert set(Base.metadata.tables) <= set(inspect(migrated_engine).get_table_names())


def test_0040_drops_the_old_reset_codes_and_its_downgrade_brings_the_table_back(
    migrated_engine, test_db_url
):
    """Forgot password sends a link since 0039; 0040 drops the unused reset-code table (owner
    2026-12-07). A downgrade recreates it empty, still closed to Supabase's Data API."""
    assert "password_resets" not in inspect(migrated_engine).get_table_names()
    cfg = alembic_config(test_db_url)
    command.downgrade(cfg, "0039")
    try:
        with migrated_engine.connect() as conn:
            rls = conn.execute(
                text("SELECT relrowsecurity FROM pg_class WHERE relname = 'password_resets'")
            ).scalar_one()
        assert rls is True
    finally:
        command.upgrade(cfg, "head")
    assert "password_resets" not in inspect(migrated_engine).get_table_names()


def test_0030_quiets_open_escalations_and_moves_staff_out_of_hostels(migrated_engine, test_db_url):
    """Escalations open before the follow-up existed don't all re-alert or hand over in the
    first sweep; staff live in no hostel (promotion clears it, owner 2026-11-08)."""
    cfg = alembic_config(test_db_url)
    command.downgrade(cfg, "0029")
    try:
        with migrated_engine.begin() as conn:
            rule_set = conn.execute(
                text("INSERT INTO rule_sets (name) VALUES ('0030 test') RETURNING id")
            ).scalar_one()
            hostel = conn.execute(
                text("INSERT INTO hostels (name, rule_set_id) VALUES ('0030 H', :r) RETURNING id"),
                {"r": rule_set},
            ).scalar_one()
            users = {
                role: conn.execute(
                    text(
                        "INSERT INTO users (role, name, email, password_hash, hostel_id) "
                        "VALUES (:role, 'X', :email, 'x', :h) RETURNING id"
                    ),
                    {"role": role, "email": f"{role}.0030@example.com", "h": hostel},
                ).scalar_one()
                for role in ("student", "warden", "admin")
            }
            outing = conn.execute(
                text(
                    "INSERT INTO outings (student_id, left_at, expected_return_at, hostel_id) "
                    "VALUES (:s, now() - interval '5 hours', now() - interval '3 hours', :h) "
                    "RETURNING id"
                ),
                {"s": users["student"], "h": hostel},
            ).scalar_one()
            conn.execute(
                text(
                    "INSERT INTO escalations (outing_id, created_at) "
                    "VALUES (:o, now() - interval '2 hours')"
                ),
                {"o": outing},
            )
        command.upgrade(cfg, "head")
        with migrated_engine.connect() as conn:
            realerted, handed_over = conn.execute(
                text("SELECT realerted_at, handed_over_at FROM escalations WHERE outing_id = :o"),
                {"o": outing},
            ).one()
            homes = dict(
                conn.execute(
                    text("SELECT role, hostel_id FROM users WHERE email LIKE '%.0030@example.com'")
                ).all()
            )
        assert realerted is not None and handed_over is not None
        assert homes == {"student": hostel, "warden": None, "admin": None}
    finally:
        command.upgrade(cfg, "head")
        with migrated_engine.begin() as conn:
            mine = "SELECT id FROM users WHERE email LIKE '%.0030@example.com'"
            conn.execute(text(f"DELETE FROM outings WHERE student_id IN ({mine})"))
            conn.execute(text("DELETE FROM users WHERE email LIKE '%.0030@example.com'"))
            conn.execute(text("DELETE FROM hostels WHERE name = '0030 H'"))
            conn.execute(text("DELETE FROM rule_sets WHERE name = '0030 test'"))


def test_0033_copies_earlier_announcements_into_the_history(migrated_engine, test_db_url):
    """Announcements sent before wave 5 appear in the history, with what the audit log kept."""
    cfg = alembic_config(test_db_url)
    command.downgrade(cfg, "0032")
    try:
        with migrated_engine.begin() as conn:
            dev = conn.execute(
                text(
                    "INSERT INTO users (role, name, email, password_hash) "
                    "VALUES ('developer', 'Dev', 'dev.0033@example.com', 'x') RETURNING id"
                )
            ).scalar_one()
            conn.execute(
                text(
                    "INSERT INTO admin_audit (actor_id, action, target) VALUES "
                    "(:d, 'announce:update', 'Lumiback 1.18.0'), (:d, 'gate:create', 'Main')"
                ),
                {"d": dev},
            )
        command.upgrade(cfg, "head")
        with migrated_engine.connect() as conn:
            rows = conn.execute(
                text("SELECT actor_id, kind, title, body, roles, devices FROM announcements")
            ).all()
        assert [tuple(r) for r in rows] == [(dev, None, "Lumiback 1.18.0", None, None, None)]
    finally:
        command.upgrade(cfg, "head")
        with migrated_engine.begin() as conn:
            mine = "SELECT id FROM users WHERE email = 'dev.0033@example.com'"
            conn.execute(text(f"DELETE FROM announcements WHERE actor_id IN ({mine})"))
            conn.execute(text(f"DELETE FROM admin_audit WHERE actor_id IN ({mine})"))
            conn.execute(text("DELETE FROM users WHERE email = 'dev.0033@example.com'"))


def test_0045_leave_enabled_defaults_off(migrated_engine, test_db_url):
    """Home leave ships dark: the campus row that exists at the upgrade gets the flag off, and
    the downgrade drops the leave table and the outing link with it."""
    cfg = alembic_config(test_db_url)
    command.downgrade(cfg, "0044")
    try:
        tables = set(inspect(migrated_engine).get_table_names())
        assert "home_leaves" not in tables
        assert "home_leave_id" not in {
            c["name"] for c in inspect(migrated_engine).get_columns("outings")
        }
        with migrated_engine.begin() as conn:
            conn.execute(text("INSERT INTO campus_settings (id) VALUES (1) ON CONFLICT DO NOTHING"))
        command.upgrade(cfg, "head")
        with migrated_engine.connect() as conn:
            flag = conn.execute(
                text("SELECT leave_enabled FROM campus_settings WHERE id = 1")
            ).scalar_one()
        assert flag is False
    finally:
        command.upgrade(cfg, "head")


SEARCH_INDEXES = {
    "ix_users_name_trgm",
    "ix_users_email_trgm",
    "ix_users_roll_no_trgm",
    "ix_users_hostel_name",
    "ix_gate_scans_result_id",
}


def search_indexes(engine) -> set[str]:
    with engine.connect() as conn:
        return SEARCH_INDEXES & set(
            conn.execute(
                text(
                    "SELECT indexname FROM pg_indexes "
                    "WHERE schemaname = 'public' AND tablename IN ('users', 'gate_scans')"
                )
            ).scalars()
        )


def test_0035_adds_the_search_indexes_and_its_downgrade_removes_them(migrated_engine, test_db_url):
    assert search_indexes(migrated_engine) == SEARCH_INDEXES
    cfg = alembic_config(test_db_url)
    command.downgrade(cfg, "0034")
    try:
        assert search_indexes(migrated_engine) == set()
        with migrated_engine.connect() as conn:  # kept: it may predate 0035 or serve others
            assert conn.execute(text("SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm'")).one()
    finally:
        command.upgrade(cfg, "head")
    assert search_indexes(migrated_engine) == SEARCH_INDEXES


def test_0038_sign_ups_waiting_at_the_upgrade_held_one_password(migrated_engine, test_db_url):
    """A sign-up waiting for its code when 0038 runs is unmarked: it verifies on the code alone,
    as it did before (at most 15 minutes of them)."""
    cfg = alembic_config(test_db_url)
    command.downgrade(cfg, "0037")
    try:
        with migrated_engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO pending_registrations (email, name, password_hash, code_hash, "
                    "expires_at) VALUES ('waiting.0038@example.com', 'W', 'x', "
                    "decode(repeat('ab', 32), 'hex'), now() + interval '15 minutes')"
                )
            )
        command.upgrade(cfg, "head")
        with migrated_engine.connect() as conn:
            marked = conn.execute(
                text(
                    "SELECT password_replaced FROM pending_registrations "
                    "WHERE email = 'waiting.0038@example.com'"
                )
            ).scalar_one()
        assert marked is False
    finally:
        command.upgrade(cfg, "head")
        with migrated_engine.begin() as conn:
            conn.execute(
                text("DELETE FROM pending_registrations WHERE email = 'waiting.0038@example.com'")
            )


@pytest.mark.parametrize(
    ("matching", "indexes"),
    [
        (_anyone_matching, {"ix_users_name_trgm", "ix_users_email_trgm", "ix_users_roll_no_trgm"}),
        (name_or_roll, {"ix_users_name_trgm", "ix_users_roll_no_trgm"}),
    ],
)
def test_the_contains_searches_can_use_their_trigram_indexes(migrated_engine, matching, indexes):
    """The indexes match the searches' expressions exactly: a search whose SQL drifts from them
    (say ILIKE, or lower() on another column) reads every user again."""
    query = select(User.id).where(matching("zzqx")).compile(dialect=migrated_engine.dialect)
    with migrated_engine.connect() as conn:
        # Only bitmap scans left: possible only through an index on the search's expressions.
        conn.execute(text("SET LOCAL enable_seqscan = off"))
        conn.execute(text("SET LOCAL enable_indexscan = off"))
        plan = "\n".join(row[0] for row in conn.exec_driver_sql(f"EXPLAIN {query}", query.params))
        conn.rollback()
    assert "Seq Scan" not in plan, plan
    assert indexes <= {name for name in SEARCH_INDEXES if name in plan}, plan


def test_outing_rules_are_seeded_from_hostel_practice(migrated_engine, test_db_url):
    # The per-test reset replaces the seeds, so rebuild the schema to read them fresh. Back past
    # 0010, which makes the campus_settings row 0014 points at the default rules: the reset
    # empties that table too, so from 0013 the seed had a row only after some other tests.
    cfg = alembic_config(test_db_url)
    command.downgrade(cfg, "0009")
    command.upgrade(cfg, "head")
    with migrated_engine.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT s.name, d.day_type, d.opens_at::text, d.return_by::text, "
                "d.max_minutes, d.needs_form, d.no_form_from::text "
                "FROM day_rules d JOIN rule_sets s ON s.id = d.rule_set_id"
            )
        ).all()
        default = conn.execute(
            text(
                "SELECT s.name FROM campus_settings c JOIN rule_sets s "
                "ON s.id = c.default_rule_set_id"
            )
        ).scalar_one()
    rules = {(name, day): rest for name, day, *rest in rows}
    weekday = ["18:00:00", "20:00:00", None, False, None]
    assert rules[("Boys' hostels", "weekday")] == weekday
    assert rules[("Girls' hostels", "weekday")] == weekday
    # Saturday isn't a weekend day for now (0015).
    assert rules[("Boys' hostels", "saturday")] == weekday
    assert rules[("Girls' hostels", "saturday")] == weekday
    # Boys: a form outing in the day, or 6-8 PM without one (0015). Girls: the form only.
    assert rules[("Boys' hostels", "sunday")] == ["10:00:00", "20:00:00", 180, True, "18:00:00"]
    assert rules[("Boys' hostels", "holiday")] == ["10:00:00", "20:00:00", 180, True, "18:00:00"]
    assert rules[("Girls' hostels", "sunday")] == ["10:00:00", "20:00:00", 300, True, None]
    assert rules[("Girls' hostels", "holiday")] == ["10:00:00", "20:00:00", 300, True, None]
    assert len(rules) == 8
    assert default == "Boys' hostels"
