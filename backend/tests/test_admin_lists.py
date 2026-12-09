"""The office's long lists (2026-12-07): the register says when it stopped short, escalations
page into the past with date and hostel filters, and People counts its list and exports it.
"""

import csv
import io
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import text

from tests import test_office_data as data
from tests.helpers import ist_now_minutes
from tests.test_people_pages import add_people

# The office data fixtures: an admin, Hostels A and B, Anna (A) and Bina (B), a warden of A.
admin, hostels, anna, bina, warden = data.admin, data.hostels, data.anna, data.bina, data.warden


def out_for(db, prefix: str, minutes_due: dict[int, int]) -> None:
    """Each "<prefix> 00n" is out, due back `minutes_due[n]` minutes from now (negative: late)."""
    for n, minutes in minutes_due.items():
        db.execute(
            text(
                "INSERT INTO outings (student_id, hostel_id, left_at, expected_return_at) "
                "SELECT id, hostel_id, now() - interval '3 hours', "
                "now() + make_interval(mins => :m) FROM users WHERE name = :name"
            ),
            {"m": minutes, "name": f"{prefix} {n:03d}"},
        )
    db.commit()


# ---------- the register says when it stopped short ----------


def test_the_register_takes_one_more_than_it_shows(client, db, admin, hostels):
    add_people(db, "Out", 1, 3, hostel=hostels["A"])
    out_for(db, "Out", {1: 30, 2: 10, 3: 20})
    r = client.get("/admin/outings", params={"limit": 2}, headers=admin)
    assert r.status_code == 200, r.text
    # Most urgent first, cut at the limit: a caller asking for one more than it shows knows
    # the list was cut.
    assert [o["name"] for o in r.json()] == ["Out 002", "Out 003"]
    assert len(client.get("/admin/outings", headers=admin).json()) == 3  # no limit: as before
    # The register's own cap, plus the one that tells it more were left out.
    assert client.get("/admin/outings", params={"limit": 501}, headers=admin).status_code == 200
    assert client.get("/admin/outings", params={"limit": 502}, headers=admin).status_code == 422
    assert client.get("/admin/outings", params={"limit": 0}, headers=admin).status_code == 422


def test_a_cut_late_list_keeps_the_most_late(client, db, admin, hostels):
    if ist_now_minutes() < 45:
        pytest.skip("too soon after midnight IST for three returns due earlier today")
    add_people(db, "Late", 1, 3, hostel=hostels["A"])
    out_for(db, "Late", {1: -10, 2: -40, 3: -25})
    r = client.get("/admin/late-today", params={"limit": 2}, headers=admin)
    assert r.status_code == 200, r.text
    # Sorted before the cut, so the cut drops the least late, never the most.
    assert [o["name"] for o in r.json()] == ["Late 002", "Late 003"]
    assert client.get("/admin/late-today", params={"limit": 502}, headers=admin).status_code == 422


# ---------- escalations page into the past ----------


def escalate(db, name: str, hours_ago: float, at: datetime | None = None) -> str:
    """`name` (a student) is out and was escalated `hours_ago` (or `at`); its created_at."""
    at = at or datetime.now(UTC) - timedelta(hours=hours_ago)
    db.execute(
        text(
            "INSERT INTO outings (student_id, hostel_id, left_at, expected_return_at) "
            "SELECT id, hostel_id, :at - interval '3 hours', :at - interval '1 hour' "
            "FROM users WHERE name = :name"
        ),
        {"at": at, "name": name},
    )
    db.execute(
        text(
            "INSERT INTO escalations (outing_id, created_at) SELECT o.id, :at FROM outings o "
            "JOIN users u ON u.id = o.student_id WHERE u.name = :name"
        ),
        {"at": at, "name": name},
    )
    db.commit()
    return at.isoformat()


@pytest.fixture
def three_escalations(db, hostels, anna, bina) -> dict[str, str]:
    """Anna (A) 3 h ago, Bina (B) 2 h ago, Chitra (A) 1 h ago."""
    add_people(db, "Chitra", 1, 1, hostel=hostels["A"])
    return {
        "Anna Rawat": escalate(db, "Anna Rawat", 3),
        "Bina Negi": escalate(db, "Bina Negi", 2),
        "Chitra 001": escalate(db, "Chitra 001", 1),
    }


def listed(client, headers, **params) -> list[str]:
    r = client.get("/admin/escalations", params={"state": "all", **params}, headers=headers)
    assert r.status_code == 200, r.text
    return [e["name"] for e in r.json()]


def test_escalations_page_older_with_a_cursor(client, admin, three_escalations):
    assert listed(client, admin) == ["Chitra 001", "Bina Negi", "Anna Rawat"]
    assert listed(client, admin, limit=2) == ["Chitra 001", "Bina Negi"]
    # The page after: older than the last one shown.
    before = three_escalations["Bina Negi"]
    assert listed(client, admin, limit=2, before=before) == ["Anna Rawat"]
    assert listed(client, admin, before=three_escalations["Anna Rawat"]) == []


def test_escalations_from_one_sweep_page_without_gaps(client, db, admin, hostels, anna, bina):
    # One sweep raises every escalation in one INSERT, so they share created_at: the cursor
    # carries the last one's id as well, or a page boundary inside the group skips the rest.
    add_people(db, "Chitra", 1, 1, hostel=hostels["A"])
    at = datetime.now(UTC) - timedelta(hours=1)
    for name in ("Anna Rawat", "Bina Negi", "Chitra 001"):
        escalate(db, name, 0, at=at)
    first = client.get("/admin/escalations", params={"state": "all"}, headers=admin).json()
    # Ties come newest id first, the same way every time.
    assert [e["id"] for e in first] == sorted((e["id"] for e in first), reverse=True)
    seen: list[dict] = []
    params: dict = {"state": "all", "limit": 2}
    for _ in range(5):
        r = client.get("/admin/escalations", params=params, headers=admin)
        assert r.status_code == 200, r.text
        page = r.json()
        seen += page
        if len(page) < 2:
            break
        params.update(before=page[-1]["created_at"], before_id=page[-1]["id"])
    assert [e["id"] for e in seen] == [e["id"] for e in first]
    assert len(seen) == 3


def test_an_escalation_id_cursor_needs_its_time(client, admin):
    r = client.get(
        "/admin/escalations",
        params={"state": "all", "before_id": "11111111-1111-4111-8111-111111111111"},
        headers=admin,
    )
    assert r.status_code == 422, r.text


def test_escalations_filter_by_hostel_and_day(client, db, admin, hostels, three_escalations):
    assert listed(client, admin, hostel_id=hostels["B"]) == ["Bina Negi"]
    # Anna's was ten days ago: a range of today only leaves it out.
    db.execute(
        text(
            "UPDATE escalations SET created_at = now() - interval '10 days' WHERE outing_id = "
            "(SELECT o.id FROM outings o JOIN users u ON u.id = o.student_id "
            "WHERE u.name = 'Anna Rawat')"
        )
    )
    db.commit()
    today = data.ist_today().isoformat()
    days = {"from": today, "to": today}
    assert "Anna Rawat" not in listed(client, admin, **days)
    old = (data.ist_today() - timedelta(days=10)).isoformat()
    assert listed(client, admin, **{"from": old, "to": old}) == ["Anna Rawat"]


def test_a_warden_cant_list_another_hostels_escalations(client, warden, hostels, three_escalations):
    assert listed(client, warden) == ["Chitra 001", "Anna Rawat"]
    r = client.get(
        "/admin/escalations", params={"state": "all", "hostel_id": hostels["B"]}, headers=warden
    )
    assert r.status_code == 404


@pytest.mark.parametrize(
    "params",
    [
        {"before": "yesterday"},
        {"before": "2026-12-01T10:00:00"},  # no time zone: which 10 o'clock?
        {"limit": 0},
        {"limit": 102},
        {"from": "2026-12-05", "to": "2026-12-01"},
        {"from": "1900-01-01"},
        {"hostel_id": "not-a-uuid"},
    ],
)
def test_escalation_filters_are_checked(client, admin, params):
    r = client.get("/admin/escalations", params={"state": "all", **params}, headers=admin)
    assert r.status_code == 422, r.text


# ---------- People: a total and a download ----------


def test_people_lists_count_on_request(client, db, admin, hostels, anna, bina):
    add_people(db, "Many", 1, 4, hostel=hostels["A"])
    r = client.get(
        "/admin/students",
        params={"hostel_id": hostels["A"], "limit": 2, "count": "true"},
        headers=admin,
    )
    assert r.status_code == 200, r.text
    assert len(r.json()) == 2
    assert r.headers["x-total-count"] == "5"  # Anna and the four, not just this page
    # Not asked: no count (the app's lists don't pay for one).
    plain = client.get("/admin/students", params={"hostel_id": hostels["A"]}, headers=admin)
    assert "x-total-count" not in plain.headers
    r = client.get("/admin/users", params={"q": "many", "limit": 1, "count": "true"}, headers=admin)
    assert r.status_code == 200, r.text
    assert r.headers["x-total-count"] == "4"


def test_a_wardens_count_is_their_hostels_only(client, db, warden, hostels, anna, bina):
    r = client.get("/admin/students", params={"count": "true"}, headers=warden)
    assert r.status_code == 200, r.text
    assert r.headers["x-total-count"] == "1"  # Anna; Bina lives in B


def read(r) -> list[list[str]]:
    assert r.status_code == 200, r.text
    assert r.headers["content-type"].startswith("text/csv")
    assert "attachment" in r.headers["content-disposition"]
    assert r.headers["cache-control"] == "private, no-store"
    return list(csv.reader(io.StringIO(r.content.decode("utf-8-sig"))))


def test_people_download_follows_the_list_filters(client, db, admin, hostels, anna, bina):
    db.execute(
        text(
            "UPDATE users SET phone = '+919876543210', deactivated_at = now() "
            "WHERE email = 'bina@geu.ac.in'"
        )
    )
    db.commit()
    rows = read(client.get("/admin/students.csv", params={"account": "off"}, headers=admin))
    assert rows[0] == ["Name", "Email", "Roll no.", "Role", "Hostel", "Account", "Phone"]
    assert rows[1:] == [
        # A leading + would start a formula: quoted, like every typed cell (it shows as text).
        ["Bina Negi", "bina@geu.ac.in", "", "Student", "Hostel B", "Turned off", "'+919876543210"]
    ]
    everyone = read(client.get("/admin/students.csv", headers=admin))
    assert [r[0] for r in everyone[1:]] == ["Anna Rawat", "Bina Negi"]  # by name


def test_a_wardens_download_is_their_hostels_only(client, warden, hostels, anna, bina):
    rows = read(client.get("/admin/students.csv", headers=warden))
    assert [r[0] for r in rows[1:]] == ["Anna Rawat"]
    r = client.get("/admin/students.csv", params={"hostel_id": hostels["B"]}, headers=warden)
    assert r.status_code == 404
    assert client.get("/admin/students.csv", headers=anna).status_code == 403
    assert client.get("/admin/students.csv").status_code == 401


def test_people_download_neutralises_typed_cells(client, db, admin, hostels, anna):
    db.execute(
        text(
            "UPDATE users SET name = '=HYPERLINK(\"http://x\")', roll_no = '+1', "
            "phone = '-1' WHERE email = 'anna@geu.ac.in'"
        )
    )
    db.commit()
    rows = read(client.get("/admin/students.csv", headers=admin))
    anna_row = next(r for r in rows if r[1] == "anna@geu.ac.in")
    assert anna_row[0] == '\'=HYPERLINK("http://x")'
    assert anna_row[2] == "'+1"
    assert anna_row[6] == "'-1"
