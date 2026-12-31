"""Latest location: sharer writes, viewers read via can_view, every visit logged (A11),
expiry/stop enforced (A4, A9), and stop cannot race with a concurrent update."""

import threading
import time
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import text

from app.realtime import LocationUpdated
from tests.helpers import befriend, share_with, signup


def fix(lat=30.3165, lng=78.0322, ago=timedelta(0), **extra):
    return {
        "lat": lat,
        "lng": lng,
        "accuracy_m": 12.5,
        "recorded_at": (datetime.now(UTC) - ago).isoformat(),
        **extra,
    }


@pytest.fixture
def shared(client):
    """riya shares with arjun; mallory is a stranger."""
    _, riya = signup(client, "riya@example.com", "Riya")
    arjun_user, arjun = signup(client, "arjun@example.com", "Arjun")
    _, mallory = signup(client, "mallory@example.com", "Mallory")
    befriend(client, riya, "arjun@example.com", arjun)
    s = share_with(client, riya, [arjun_user["id"]])
    return {"riya": riya, "arjun": arjun, "mallory": mallory, "s": s, "id": s["id"]}


def put(client, x, body):
    return client.put(f"/sessions/{x['id']}/location", json=body, headers=x["riya"])


def get(client, x, who):
    return client.get(f"/sessions/{x['id']}/location", headers=x[who])


def test_viewer_reads_the_latest_location(client, shared):
    assert get(client, shared, "arjun").json()["location"] is None  # before first update
    assert put(client, shared, fix(lat=30.1)).status_code == 204
    assert put(client, shared, fix(lat=30.2)).status_code == 204
    loc = get(client, shared, "arjun").json()["location"]
    assert loc["lat"] == 30.2 and loc["stale"] is False


def test_only_one_row_is_kept(client, shared, db):
    for i in range(5):
        put(client, shared, fix(lat=30 + i / 10))
    assert db.execute(text("SELECT count(*) FROM locations")).scalar_one() == 1


def test_out_of_order_update_does_not_overwrite_newer(client, shared):
    put(client, shared, fix(lat=31.0))
    put(client, shared, fix(lat=29.0, ago=timedelta(seconds=30)))  # arrives late
    assert get(client, shared, "arjun").json()["location"]["lat"] == 31.0


def test_a_slow_device_clock_is_not_shown_as_stale(client, shared):
    """Stale means the server has not heard from the phone, whatever the phone's clock says."""
    put(client, shared, fix(ago=timedelta(minutes=5)))
    loc = get(client, shared, "arjun").json()["location"]
    assert loc["stale"] is False
    # The device's own time is still what viewers are shown.
    assert datetime.fromisoformat(loc["recorded_at"]) < datetime.now(UTC) - timedelta(minutes=4)


def test_a_fix_goes_stale_by_server_time(client, shared, db):
    put(client, shared, fix())
    assert get(client, shared, "arjun").json()["location"]["stale"] is False
    db.execute(text("UPDATE locations SET received_at = now() - interval '2 minutes'"))
    db.commit()
    assert get(client, shared, "arjun").json()["location"]["stale"] is True

    put(client, shared, fix())  # the next fix is the server hearing from the phone again
    assert get(client, shared, "arjun").json()["location"]["stale"] is False


def test_a_repeated_or_older_fix_does_not_keep_a_share_looking_live(client, shared, db):
    body = fix()
    put(client, shared, body)
    db.execute(text("UPDATE locations SET received_at = now() - interval '2 minutes'"))
    db.commit()
    put(client, shared, body)  # the same fix again
    put(client, shared, fix(ago=timedelta(seconds=30)))  # and one from before it
    assert get(client, shared, "arjun").json()["location"]["stale"] is True


@pytest.mark.parametrize(
    "make",
    [
        lambda: fix(lat=91),
        lambda: fix(lng=-181),
        lambda: fix(accuracy_m=-1),
        lambda: {**fix(), "recorded_at": "2026-10-05T10:00:00"},  # naive: no timezone
        lambda: fix(ago=timedelta(minutes=-10)),  # 10 minutes in the future
        lambda: {**fix(), "speed": 3},  # unknown field
    ],
)
def test_bad_location_updates_rejected(client, shared, make):
    # Built when the test runs, not when pytest collects: a long suite reaches this test more
    # than 10 minutes after collection, when a collection-time "future" is already past.
    assert put(client, shared, make()).status_code == 422


def test_only_the_sharer_can_write(client, shared):
    for who in ("arjun", "mallory"):
        r = client.put(f"/sessions/{shared['id']}/location", json=fix(), headers=shared[who])
        assert r.status_code == 404, who


def test_strangers_and_unknown_sessions_get_404(client, shared):
    assert get(client, shared, "mallory").status_code == 404
    r = client.get(f"/sessions/{uuid.uuid4()}/location", headers=shared["arjun"])
    assert r.status_code == 404


def test_mock_fix_is_kept_beside_the_last_real_one(client, shared, db):
    """A mock-location app replaces the phone's fix, so the last real one stays visible."""
    put(client, shared, fix(lat=30.3, ago=timedelta(seconds=20)))
    put(client, shared, fix(lat=12.9, mocked=True))
    put(client, shared, fix(lat=13.0, mocked=True, ago=timedelta(seconds=5)))  # late, older
    body = get(client, shared, "arjun").json()
    assert body["location"]["lat"] == 30.3
    assert body["mocked_location"]["lat"] == 12.9
    assert db.execute(text("SELECT count(*) FROM locations")).scalar_one() == 2

    # Turning the mock app off: real fixes resume; the mock one stays as a record of it.
    put(client, shared, fix(lat=30.31))
    body = get(client, shared, "arjun").json()
    assert body["location"]["lat"] == 30.31
    assert body["mocked_location"]["lat"] == 12.9
    assert body["location"]["recorded_at"] > body["mocked_location"]["recorded_at"]


def test_clients_that_never_send_the_flag_are_treated_as_real(client, shared):
    put(client, shared, fix(lat=30.2))  # no "mocked" key: app versions before the flag
    body = get(client, shared, "arjun").json()
    assert body["location"]["lat"] == 30.2 and body["mocked_location"] is None


def test_stop_deletes_mock_fixes_too(client, shared, db):
    put(client, shared, fix())
    put(client, shared, fix(mocked=True))
    client.post(f"/sessions/{shared['id']}/stop", headers=shared["riya"])
    assert db.execute(text("SELECT count(*) FROM locations")).scalar_one() == 0


def test_stop_cuts_reads_and_writes(client, shared, db):
    put(client, shared, fix())
    client.post(f"/sessions/{shared['id']}/stop", headers=shared["riya"])
    assert get(client, shared, "arjun").status_code == 403
    assert put(client, shared, fix()).status_code == 409
    assert db.execute(text("SELECT count(*) FROM locations")).scalar_one() == 0


def test_expired_session_cuts_reads_and_writes_without_the_job(client, shared, db):
    """A4 (HTTP)."""
    put(client, shared, fix())
    db.execute(
        text(
            "UPDATE share_sessions SET created_at = now() - interval '2 hours', "
            "ends_at = now() - interval '1 second'"
        )
    )
    db.commit()
    assert get(client, shared, "arjun").status_code == 403
    assert put(client, shared, fix()).status_code == 409


def access_log(client, x):
    log = client.get(f"/sessions/{x['id']}/access-log", headers=x["riya"])
    assert log.status_code == 200
    return log.json()


def test_a_viewers_visit_is_logged_once_for_the_sharer(client, shared):
    """A11 (HTTP): reads close together are one visit, so one row."""
    put(client, shared, fix())
    get(client, shared, "arjun")
    get(client, shared, "arjun")
    get(client, shared, "riya")  # the sharer's own reads are not logged

    assert [(e["viewer_name"], e["kind"], e["channel"]) for e in access_log(client, shared)] == [
        ("Arjun", "user", "http"),
    ]


def test_a_later_visit_is_a_new_row(client, shared, db):
    put(client, shared, fix())
    get(client, shared, "arjun")
    db.execute(text("UPDATE access_log SET viewed_at = viewed_at - interval '11 minutes'"))
    db.commit()
    get(client, shared, "arjun")

    times = [e["viewed_at"] for e in access_log(client, shared)]
    assert len(times) == 2
    assert times == sorted(times, reverse=True)


def test_a_long_visit_moves_its_time_forward(client, shared, db):
    """ "Last at" stays right while someone keeps watching, without a row per read."""
    put(client, shared, fix())
    get(client, shared, "arjun")
    db.execute(text("UPDATE access_log SET viewed_at = viewed_at - interval '2 minutes'"))
    db.commit()
    get(client, shared, "arjun")

    assert db.execute(
        text("SELECT count(*), max(viewed_at) > now() - interval '30 seconds' FROM access_log")
    ).one() == (1, True)

    # Under a minute since the last move: nothing is written at all.
    before = db.execute(text("SELECT viewed_at FROM access_log")).scalar_one()
    get(client, shared, "arjun")
    assert db.execute(text("SELECT viewed_at FROM access_log")).scalar_one() == before


def test_one_busy_viewer_cannot_hide_another(client):
    """The list holds the newest 200 rows: a screen that reads every few seconds used to fill
    it alone and push every other viewer out."""
    _, riya = signup(client, "riya@example.com", "Riya")
    arjun_user, arjun = signup(client, "arjun@example.com", "Arjun")
    kabir_user, kabir = signup(client, "kabir@example.com", "Kabir")
    befriend(client, riya, "arjun@example.com", arjun)
    befriend(client, riya, "kabir@example.com", kabir)
    s = share_with(client, riya, [arjun_user["id"], kabir_user["id"]])
    x = {"id": s["id"], "riya": riya, "arjun": arjun, "kabir": kabir}
    put(client, x, fix())

    assert get(client, x, "arjun").status_code == 200
    for _ in range(250):
        assert get(client, x, "kabir").status_code == 200

    assert sorted(e["viewer_name"] for e in access_log(client, x)) == ["Arjun", "Kabir"]


def test_access_log_is_private_to_the_sharer(client, shared):
    for who in ("arjun", "mallory"):
        r = client.get(f"/sessions/{shared['id']}/access-log", headers=shared[who])
        assert r.status_code == 404, who


def test_guest_reads_only_after_approval_and_is_logged_by_label(client):
    _, riya = signup(client, "riya@example.com", "Riya")
    s = client.post("/sessions", json={"source": "tab_live"}, headers=riya).json()
    code = client.post(f"/sessions/{s['id']}/codes", headers=riya).json()["code"]
    joined = client.post("/codes/redeem", json={"code": code, "guest_label": "Mom"}).json()
    guest = {"X-Guest-Token": joined["guest_token"]}
    client.put(f"/sessions/{s['id']}/location", json=fix(), headers=riya)

    assert client.get(f"/sessions/{s['id']}/location", headers=guest).status_code == 403
    client.post(f"/sessions/{s['id']}/viewers/{joined['viewer_id']}/approve", headers=riya)
    assert client.get(f"/sessions/{s['id']}/location", headers=guest).status_code == 200

    log = client.get(f"/sessions/{s['id']}/access-log", headers=riya).json()
    assert [(e["viewer_name"], e["kind"]) for e in log] == [("Mom", "guest")]


def test_update_notifies_subscribers(client, shared):
    seen: list = []

    async def spy(event):
        seen.append(event)

    client.app.state.hub.subscribe(uuid.UUID(shared["id"]), spy)
    put(client, shared, fix())
    assert seen == [LocationUpdated(uuid.UUID(shared["id"]))]


def test_update_racing_a_stop_never_leaves_a_location_behind(client, shared, db):
    """Hold stop's row lock open, send an update (it must wait), then finish the stop."""
    db.execute(
        text(
            "UPDATE share_sessions SET status = 'revoked', ended_at = now(), "
            "ended_reason = 'stopped_by_sharer' WHERE id = :s"
        ),
        {"s": shared["id"]},
    )  # transaction stays open: the row is locked

    result: dict = {}
    worker = threading.Thread(target=lambda: result.update(r=put(client, shared, fix())))
    worker.start()
    time.sleep(0.5)
    assert worker.is_alive(), "update should be blocked on the session row lock"

    db.execute(text("DELETE FROM locations WHERE session_id = :s"), {"s": shared["id"]})
    db.commit()  # stop completes
    worker.join(timeout=10)

    assert result["r"].status_code == 409
    assert db.execute(text("SELECT count(*) FROM locations")).scalar_one() == 0
