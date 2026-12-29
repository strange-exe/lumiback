"""The browser tests' seed (scripts/e2e_server.py --seed), run against the test database."""

import importlib.util

from sqlalchemy import Engine, text

from app.security.passwords import verify_password
from tests.conftest import BACKEND


def load_e2e_server():
    spec = importlib.util.spec_from_file_location("e2e_server", BACKEND / "scripts/e2e_server.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_seed_adds_a_second_student_like_the_first(clean_db: Engine, test_db_url: str) -> None:
    e2e = load_e2e_server()
    e2e.reset_and_seed(test_db_url, seed=True)
    with clean_db.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT email, role, hostel, hostel_id, email_verified_at IS NOT NULL AS verified, "
                "password_hash FROM users WHERE email IN (:one, :two)"
            ),
            {"one": e2e.E2E_EMAIL, "two": e2e.E2E_TWO_EMAIL},
        ).all()
    # Keyed by email, not ORDER BY: where '-' sorts against '@' depends on the database's
    # collation, which differs between this repo's CI runner and a local Postgres.
    by_email = {r.email: r for r in rows}
    assert sorted(by_email) == sorted(["e2e@geu.ac.in", "e2e-two@geu.ac.in"])
    first, second = by_email["e2e@geu.ac.in"], by_email["e2e-two@geu.ac.in"]
    # The same kind of account: a verified student in the same hostel, the shared password.
    for r in (first, second):
        assert r.role == "student"
        assert r.verified
        assert verify_password(r.password_hash, e2e.E2E_PASSWORD)
    assert (second.hostel, second.hostel_id) == (first.hostel, first.hostel_id)
    # Hostel text only, no linked hostel: the warden's register and board stay empty unless
    # --demo fills them (the seed's comment, and the office specs' counts, rely on it).
    assert first.hostel == "Hostel 3"
    assert first.hostel_id is None
    assert second.hostel_id is None
    # Two people, so each has its own hourly check-out allowance.
    assert first.email != second.email


def test_e2e_helpers_sign_in_as_the_seeded_second_student() -> None:
    helpers = (BACKEND.parent / "apps/web/e2e/helpers.ts").read_text()
    e2e = load_e2e_server()
    assert f'STUDENT_TWO = {{ email: "{e2e.E2E_TWO_EMAIL}", password: E2E_PASSWORD }}' in helpers
