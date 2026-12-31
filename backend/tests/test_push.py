"""Push: device tokens, who gets notified for what, the Expo sender, and the overdue sweep."""

import asyncio
import dataclasses
import functools
import json
import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy import text

from app.api import devices
from app.jobs.expiry import sweep
from app.push import ExpoPushSender, MemoryPushSender, PushMessage
from app.security.rate_limit import Limit
from tests.helpers import signup, too_many_message

TOKEN = "ExponentPushToken[riyaPhone0001]"
OTHER = "ExponentPushToken[arjunPhone002]"


@pytest.fixture
def push(client) -> MemoryPushSender:
    sender = MemoryPushSender()
    client.app.state.push = sender
    return sender


def register_token(
    client, headers, token=TOKEN, muted=(), draws_updates=None, safety=None, draws_checks=None
):
    body = {"token": token, "platform": "android", "muted": list(muted)}
    if draws_updates is not None:  # apps up to 1.20.0 don't send it
        body["draws_updates"] = draws_updates
    if safety is not None:  # apps before the "Safety alerts" channel don't send it
        body["safety"] = safety
    if draws_checks is not None:  # nor this: they can't draw the late check's buttons
        body["draws_checks"] = draws_checks
    r = client.post("/devices/push-token", json=body, headers=headers)
    assert r.status_code == 204, r.text


def draws_updates(db, token=TOKEN) -> bool:
    return db.execute(
        text("SELECT draws_updates FROM push_tokens WHERE token = :t"), {"t": token}
    ).scalar_one()


def tokens(db) -> list[tuple[str, str]]:
    return [
        tuple(r)
        for r in db.execute(
            text(
                "SELECT t.token, u.email FROM push_tokens t JOIN users u ON u.id = t.user_id "
                "ORDER BY t.token"
            )
        )
    ]


# ---------- device tokens ----------


def test_register_is_idempotent(client, db):
    _, riya = signup(client, "riya@example.com", "Riya")
    register_token(client, riya)
    register_token(client, riya)
    assert tokens(db) == [(TOKEN, "riya@example.com")]


def test_a_token_follows_whoever_signed_in_last(client, db):
    _, riya = signup(client, "riya@example.com", "Riya")
    _, arjun = signup(client, "arjun@example.com", "Arjun")
    register_token(client, riya)
    register_token(client, arjun)  # same phone, handed over
    assert tokens(db) == [(TOKEN, "arjun@example.com")]


def test_the_same_new_token_registered_at_once_never_fails(client, db):
    """The app registers on start and again right after sign-in: both requests can find no
    row and both insert. The second must update, not fail with a duplicate."""
    from concurrent.futures import ThreadPoolExecutor

    _, riya = signup(client, "riya@example.com", "Riya")

    def register(token: str) -> int:
        body = {"token": token, "platform": "android", "muted": []}
        return client.post("/devices/push-token", json=body, headers=riya).status_code

    for n in range(5):
        token = f"ExponentPushToken[raceToken{n:05d}]"
        with ThreadPoolExecutor(max_workers=6) as pool:
            codes = list(pool.map(register, [token] * 6))
        assert codes == [204] * 6
    assert len(tokens(db)) == 5


def test_registration_is_rate_limited_per_account(client, db, monkeypatch):
    monkeypatch.setattr(devices, "PUSH_TOKENS_PER_USER", Limit(max_hits=3, window_seconds=3600))
    _, riya = signup(client, "riya@example.com", "Riya")
    _, arjun = signup(client, "arjun@example.com", "Arjun")
    for _ in range(3):
        register_token(client, riya)
    body = {"token": TOKEN, "platform": "android", "muted": []}
    r = client.post("/devices/push-token", json=body, headers=riya)
    assert r.status_code == 429
    assert r.json()["detail"] == too_many_message(r)
    register_token(client, arjun, token=OTHER)  # counted per account, not for everyone


def test_an_account_keeps_only_its_newest_tokens(client, db):
    _, riya = signup(client, "riya@example.com", "Riya")
    _, arjun = signup(client, "arjun@example.com", "Arjun")
    register_token(client, arjun, token=OTHER)
    made = [f"ExponentPushToken[riyaPhone{n:05d}]" for n in range(12)]
    for token in made:
        register_token(client, riya, token=token)
    # Someone else's phone is not counted with hers; her two oldest are gone.
    hers = [(token, "riya@example.com") for token in made[2:]]
    assert tokens(db) == [(OTHER, "arjun@example.com"), *hers]

    register_token(client, riya, token=made[2])  # seen again: no longer the oldest
    register_token(client, riya, token=made[0])
    kept = [token for token, email in tokens(db) if email == "riya@example.com"]
    assert kept == sorted([made[0], made[2], *made[4:]])


def test_two_phones_both_stay_registered(client, db):
    _, riya = signup(client, "riya@example.com", "Riya")
    register_token(client, riya)
    register_token(client, riya, token=OTHER)
    register_token(client, riya)
    assert tokens(db) == [(OTHER, "riya@example.com"), (TOKEN, "riya@example.com")]


def test_only_the_owner_can_remove_a_token(client, db):
    _, riya = signup(client, "riya@example.com", "Riya")
    _, arjun = signup(client, "arjun@example.com", "Arjun")
    register_token(client, riya)
    body = {"token": TOKEN, "platform": "android"}
    assert client.post("/devices/push-token/remove", json=body, headers=arjun).status_code == 204
    assert tokens(db) == [(TOKEN, "riya@example.com")]
    assert client.post("/devices/push-token/remove", json=body, headers=riya).status_code == 204
    assert tokens(db) == []


@pytest.mark.parametrize("token", ["not-a-token", "ExponentPushToken[]", "ExpoPushToken[a b]"])
def test_malformed_tokens_are_refused(client, token):
    _, riya = signup(client, "riya@example.com", "Riya")
    r = client.post(
        "/devices/push-token", json={"token": token, "platform": "android"}, headers=riya
    )
    assert r.status_code == 422


def test_registering_needs_an_account(client):
    body = {"token": TOKEN, "platform": "android"}
    assert client.post("/devices/push-token", json=body).status_code == 401


def test_registration_says_whether_the_app_draws_update_notices(client, db):
    """An app that can draw the update notice itself (its background task) says so each time
    it registers; an older app, or the same phone back on older JS, doesn't, and loses it."""
    _, riya = signup(client, "riya@example.com", "Riya")
    register_token(client, riya)
    assert draws_updates(db) is False
    register_token(client, riya, draws_updates=True)
    assert draws_updates(db) is True
    register_token(client, riya)  # re-registered without it: an update rolled back
    assert draws_updates(db) is False
    r = client.post(
        "/devices/push-token",
        json={"token": TOKEN, "platform": "android", "draws_updates": "sometimes"},
        headers=riya,
    )
    assert r.status_code == 422


def test_registration_says_whether_the_app_has_the_safety_channel(client, db):
    """The "Safety alerts" channel and the late check's buttons: said again at every
    registration, so a phone back on older JS (an update rolled back) loses both."""
    _, riya = signup(client, "riya@example.com", "Riya")

    def flags() -> tuple[bool, bool]:
        row = db.execute(
            text("SELECT safety, draws_checks FROM push_tokens WHERE token = :t"), {"t": TOKEN}
        ).one()
        return (row.safety, row.draws_checks)

    register_token(client, riya)
    assert flags() == (False, False)
    register_token(client, riya, safety=True, draws_checks=True)
    assert flags() == (True, True)
    register_token(client, riya)
    assert flags() == (False, False)


# ---------- who gets notified ----------


def open_share(client, headers) -> dict:
    r = client.post("/sessions", json={"source": "app", "duration_minutes": 60}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


def test_follow_request_and_approval_are_pushed(client, push):
    _, riya = signup(client, "riya@example.com", "Riya")
    _, arjun = signup(client, "arjun@example.com", "Arjun")
    register_token(client, riya, TOKEN)
    register_token(client, arjun, OTHER)
    share = open_share(client, riya)
    code = client.post(f"/sessions/{share['id']}/codes", headers=riya).json()["code"]

    joined = client.post("/codes/redeem", json={"code": code}, headers=arjun)
    assert joined.status_code == 200, joined.text
    viewer_id = joined.json()["viewer_id"]
    assert push.outbox == [
        (
            [TOKEN],
            PushMessage(
                title="Follow request: Arjun",
                body="A Lumiback student. Open Lumiback to approve or decline.",
                url="/live",
                # A second request from the same viewer replaces this one; a join code is
                # short-lived, so an hour-old request isn't worth delivering.
                tag=f"follow-request:{viewer_id}",
                ttl=3600,
            ),
        )
    ]

    r = client.post(f"/sessions/{share['id']}/viewers/{viewer_id}/approve", headers=riya)
    assert r.status_code == 200, r.text
    assert push.outbox[-1] == (
        [OTHER],
        PushMessage(
            title="Access granted: Riya",
            body="Live location is now visible.",
            # The follower's own screen, not the sharer's Live tab.
            url="/live?view=follow",
            channel="share-status",
            tag=f"share:{share['id']}",
            ttl=24 * 3600,
        ),
    )


def test_a_guest_request_says_it_is_a_guest_and_not_the_contact(client, push):
    """The emergency contact never asks: a request pushed to the student is never them."""
    _, riya = signup(client, "riya@example.com", "Riya")
    register_token(client, riya, TOKEN)
    share = open_share(client, riya)
    code = client.post(f"/sessions/{share['id']}/codes", headers=riya).json()["code"]
    label = "Sunita (" + chr(0x0435) + "mergency contact)"  # a look-alike of the contact
    joined = client.post("/codes/redeem", json={"code": code, "guest_label": label})
    assert joined.is_success
    assert push.outbox == [
        (
            [TOKEN],
            PushMessage(
                title=f"Follow request: {label} (guest)",
                body="Joined with a code, no account. Your emergency contact never has to ask.",
                url="/live",
                tag=f"follow-request:{joined.json()['viewer_id']}",
                ttl=3600,
            ),
        )
    ]


def test_guests_get_no_push_and_users_without_devices_are_skipped(client, push):
    _, riya = signup(client, "riya@example.com", "Riya")  # no device registered
    share = open_share(client, riya)
    code = client.post(f"/sessions/{share['id']}/codes", headers=riya).json()["code"]
    joined = client.post("/codes/redeem", json={"code": code, "guest_label": "Mom"}).json()
    client.post(f"/sessions/{share['id']}/viewers/{joined['viewer_id']}/approve", headers=riya)
    assert push.outbox == []


def test_dead_tokens_are_pruned_after_a_send(client, db, push):
    _, riya = signup(client, "riya@example.com", "Riya")
    _, arjun = signup(client, "arjun@example.com", "Arjun")
    register_token(client, riya, TOKEN)
    push.dead.add(TOKEN)  # Expo says the app was uninstalled
    share = open_share(client, riya)
    code = client.post(f"/sessions/{share['id']}/codes", headers=riya).json()["code"]
    client.post("/codes/redeem", json={"code": code}, headers=arjun)
    assert len(push.outbox) == 1
    assert tokens(db) == []


def test_a_failing_sender_never_breaks_the_request(client):
    class Broken:
        async def send(self, tokens, message):
            raise httpx.ConnectError("push service down")

    client.app.state.push = Broken()
    _, riya = signup(client, "riya@example.com", "Riya")
    _, arjun = signup(client, "arjun@example.com", "Arjun")
    register_token(client, riya)
    share = open_share(client, riya)
    code = client.post(f"/sessions/{share['id']}/codes", headers=riya).json()["code"]
    assert client.post("/codes/redeem", json={"code": code}, headers=arjun).status_code == 200


def test_muted_channels_are_skipped_per_phone(client, db, push):
    _, riya = signup(client, "riya@example.com", "Riya")
    _, arjun = signup(client, "arjun@example.com", "Arjun")
    register_token(client, riya, TOKEN, muted=["follow-requests"])
    register_token(client, riya, "ExponentPushToken[riyaTablet003]")  # her other device
    share = open_share(client, riya)
    code = client.post(f"/sessions/{share['id']}/codes", headers=riya).json()["code"]
    client.post("/codes/redeem", json={"code": code}, headers=arjun)
    assert push.outbox[-1][0] == ["ExponentPushToken[riyaTablet003]"]

    register_token(client, riya, TOKEN, muted=[])  # switched back on
    stored = db.execute(text("SELECT muted FROM push_tokens WHERE token = :t"), {"t": TOKEN})
    assert stored.scalar_one() == []


@pytest.mark.parametrize("channel", ["everything", "safety-alerts"])
def test_unknown_channels_cant_be_muted(client, channel):
    """Nor can "Safety alerts": late checks, escalations and Help always come through."""
    _, riya = signup(client, "riya@example.com", "Riya")
    r = client.post(
        "/devices/push-token",
        json={"token": TOKEN, "platform": "android", "muted": [channel]},
        headers=riya,
    )
    assert r.status_code == 422


# ---------- Expo sender ----------


def test_expo_sender_batches_and_reports_unregistered_devices():
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        sent = json.loads(request.content)
        tickets = [
            {"status": "error", "details": {"error": "DeviceNotRegistered"}}
            if m["to"].endswith("dead]")
            else {"status": "ok", "id": f"ticket-{m['to']}"}
            for m in sent
        ]
        return httpx.Response(200, json={"data": tickets})

    sender = ExpoPushSender("expo-access", transport=httpx.MockTransport(handler))
    many = [f"ExponentPushToken[t{i:04}]" for i in range(150)] + ["ExponentPushToken[dead]"]
    message = PushMessage(title="Hi", body="There", url="/today", channel="reminders")

    result = asyncio.run(sender.send(many, message))

    assert result.dead == {"ExponentPushToken[dead]"}
    assert result.failed == set()
    # Each accepted message keeps its ticket id, to fetch the receipt later.
    assert result.tickets == {f"ticket-{t}": t for t in many[:150]}
    assert [len(json.loads(r.content)) for r in requests] == [100, 51]
    assert requests[0].headers["Authorization"] == "Bearer expo-access"
    first = json.loads(requests[0].content)[0]
    assert first == {
        "to": "ExponentPushToken[t0000]",
        "title": "Hi",
        "body": "There",
        "data": {"url": "/today"},
        "sound": "default",
        "priority": "high",
        "channelId": "reminders",
    }


def test_expo_sender_omits_a_missing_url():
    sent: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.extend(json.loads(request.content))
        return httpx.Response(200, json={"data": [{"status": "ok", "id": "x"}]})

    sender = ExpoPushSender(None, transport=httpx.MockTransport(handler))
    message = PushMessage(title="Hi", body="There", channel="return-reminders")
    assert asyncio.run(sender.send([TOKEN], message)).accepted == {TOKEN}
    assert sent[0]["data"] == {}  # the app then opens its default screen
    # Nothing optional is sent unless the message asks for it.
    assert not {"tag", "categoryId", "richContent", "ttl", "subtitle"} & set(sent[0])


def test_expo_sender_sends_tag_category_image_and_ttl():
    """Wave 5: `tag` replaces the notification already shown with the same tag (Android),
    `categoryId` adds the app's action buttons, `richContent.image` the expanded picture, `ttl`
    how long Expo may keep trying. `subtitle` is never sent: Android drops it (spike 2026-11-09)."""
    sent: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.extend(json.loads(request.content))
        return httpx.Response(200, json={"data": [{"status": "ok", "id": "x"}]})

    sender = ExpoPushSender(None, transport=httpx.MockTransport(handler))
    message = PushMessage(
        title="Now live: Running late",
        body="Shift your due-back time once per outing.",
        channel="app-updates",
        kind="app-update",
        tag="lumiback-update",
        category="app_update",
        image="https://lumiback.test/app/banners/lantern.png",
        ttl=3 * 24 * 3600,
    )
    assert asyncio.run(sender.send([TOKEN], message)).accepted == {TOKEN}
    assert sent[0] == {
        "to": TOKEN,
        "title": "Now live: Running late",
        "body": "Shift your due-back time once per outing.",
        "data": {"kind": "app-update"},
        "sound": "default",
        "priority": "high",
        "channelId": "app-updates",
        "tag": "lumiback-update",
        "categoryId": "app_update",
        "richContent": {"image": "https://lumiback.test/app/banners/lantern.png"},
        "ttl": 259200,
    }


def expo_json(message: PushMessage, to: str = TOKEN) -> dict:
    """The JSON the Expo sender posts for one phone."""
    sent: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.extend(json.loads(request.content))
        return httpx.Response(200, json={"data": [{"status": "ok", "id": "x"}]})

    sender = ExpoPushSender(None, transport=httpx.MockTransport(handler))
    assert asyncio.run(sender.send([to], message)).accepted == {to}
    [one] = sent
    return one


UPDATE = PushMessage(
    title="Now live: Running late",
    body="Shift your due-back time once per outing.",
    channel="app-updates",
    kind="app-update",
    tag="lumiback-update",
    category="app_update",
    image="https://lumiback.test/app/banners/lantern.png",
    ttl=3 * 24 * 3600,
)


def test_a_data_only_push_carries_nothing_android_would_draw_itself():
    """Lead's spike, 2026-11-09: any title, body, channelId (or category, sound) makes Android
    draw the push itself, without the buttons, and the app's task never runs. Data-only, the
    app's task draws it, with the Changelog and Update buttons, even with the app closed."""
    message = dataclasses.replace(UPDATE, data_only=True)
    assert expo_json(message) == {
        "to": TOKEN,
        "data": {
            "lumiback": "app_update",
            "title": "Now live: Running late",
            "body": "Shift your due-back time once per outing.",
            "tag": "lumiback-update",
            "kind": "app-update",
            "image": "https://lumiback.test/app/banners/lantern.png",
        },
        "priority": "high",
        "ttl": 259200,
    }
    # Whatever else the message names, nothing visible ever reaches Expo.
    loud = dataclasses.replace(message, url="/today", urgent=True)
    sent = expo_json(loud)
    visible = {"title", "body", "channelId", "categoryId", "sound", "richContent", "subtitle"}
    assert visible & set(sent) == set()
    assert sent["data"]["url"] == "/today"
    # No picture, no ttl: neither is sent.
    bare = expo_json(dataclasses.replace(message, image=None, ttl=None))
    assert set(bare) == {"to", "data", "priority"} and "image" not in bare["data"]


def test_a_saved_message_comes_back_the_same_in_either_shape():
    """The outbox saves messages with dataclasses.asdict and rebuilds them with from_saved."""
    for message in (UPDATE, dataclasses.replace(UPDATE, data_only=True)):
        assert PushMessage.from_saved(dataclasses.asdict(message)) == message
    # Saved before data_only existed: visible, as it was. Saved by a newer version with a field
    # this one doesn't know: the field is dropped and the message still goes out.
    old = {k: v for k, v in dataclasses.asdict(UPDATE).items() if k != "data_only"}
    assert PushMessage.from_saved(old) == UPDATE
    assert PushMessage.from_saved({**old, "newer": 1}) == UPDATE


def test_every_push_names_a_tag_and_a_ttl():
    """Every message the API builds says what it replaces (its tag: a repeat of the same
    thing replaces the one shown) and how long it is worth delivering (its ttl)."""
    import ast
    import pathlib

    app = pathlib.Path(__file__).resolve().parents[1] / "app"
    calls = []
    for path in app.rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Name)
                and node.func.id == "PushMessage"
                and node.keywords
                and node.keywords[0].arg is not None  # PushMessage(**saved): the outbox's copy
            ):
                calls.append((path.name, node.lineno, {k.arg for k in node.keywords}))
    assert len(calls) >= 15, calls  # the walk found them (not a vacuous pass)
    missing = [(name, line) for name, line, args in calls if not {"tag", "ttl"} <= args]
    assert missing == []


def expo(handler, sleeps: list[float] | None = None) -> ExpoPushSender:
    async def sleep(seconds: float) -> None:
        if sleeps is not None:
            sleeps.append(seconds)

    return ExpoPushSender(None, transport=httpx.MockTransport(handler), sleep=sleep)


def ok_ticket(request: httpx.Request) -> httpx.Response:
    sent = json.loads(request.content)
    return httpx.Response(200, json={"data": [{"status": "ok", "id": "t1"} for _ in sent]})


def test_expo_sender_retries_network_errors_and_server_errors_with_backoff():
    answers = iter(
        [
            httpx.ConnectError("no route"),
            httpx.Response(503, json={"errors": [{"code": "INTERNAL"}]}),
            None,  # then it works
        ]
    )
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        answer = next(answers)
        if isinstance(answer, Exception):
            raise answer
        return answer or ok_ticket(request)

    sleeps: list[float] = []
    result = asyncio.run(expo(handler, sleeps).send([TOKEN], PushMessage(title="a", body="b")))
    assert result.tickets == {"t1": TOKEN}
    assert calls == 3
    assert sleeps == [1.0, 2.0]  # exponential


def test_expo_sender_gives_up_after_three_tries():
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(502)

    sleeps: list[float] = []
    result = asyncio.run(expo(handler, sleeps).send([TOKEN], PushMessage(title="a", body="b")))
    assert calls == 3
    assert len(sleeps) == 2
    assert result.failed == {TOKEN}  # reported, not raised
    assert result.dead == set() and result.tickets == {}


def test_expo_sender_honours_retry_after_on_429_within_a_cap():
    answers = iter([httpx.Response(429, headers={"Retry-After": "120"}), None])

    def handler(request: httpx.Request) -> httpx.Response:
        return next(answers) or ok_ticket(request)

    sleeps: list[float] = []
    result = asyncio.run(expo(handler, sleeps).send([TOKEN], PushMessage(title="a", body="b")))
    assert result.accepted == {TOKEN}
    assert sleeps == [8.0]  # capped: a send never waits minutes


def test_expo_sender_never_retries_a_bad_request():
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(400, json={"errors": [{"code": "VALIDATION_ERROR"}]})

    result = asyncio.run(expo(handler).send([TOKEN], PushMessage(title="a", body="b")))
    assert calls == 1
    assert result.failed == {TOKEN}


def test_expo_sender_keeps_going_when_one_batch_fails():
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls <= 3:  # the first batch fails on every try
            return httpx.Response(500)
        return ok_ticket(request)

    many = [f"ExponentPushToken[t{i:04}]" for i in range(101)]
    result = asyncio.run(expo(handler).send(many, PushMessage(title="a", body="b")))
    assert result.failed == set(many[:100])
    assert result.accepted == {many[100]}


def test_other_ticket_errors_keep_the_token():
    def handler(request: httpx.Request) -> httpx.Response:
        error = {"status": "error", "message": "too big", "details": {"error": "MessageTooBig"}}
        return httpx.Response(200, json={"data": [error]})

    result = asyncio.run(expo(handler).send([TOKEN], PushMessage(title="a", body="b")))
    assert result.dead == set()
    assert result.failed == {TOKEN}


def test_expo_receipts_are_fetched_in_batches_of_1000():
    bodies: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/--/api/v2/push/getReceipts"
        body = json.loads(request.content)
        bodies.append(body)
        return httpx.Response(200, json={"data": {i: {"status": "ok"} for i in body["ids"][:1]}})

    ids = [f"ticket-{i}" for i in range(1500)]
    found = asyncio.run(expo(handler).receipts(ids))
    assert [len(b["ids"]) for b in bodies] == [1000, 500]
    assert found == {"ticket-0": {"status": "ok"}, "ticket-1000": {"status": "ok"}}


def test_notify_user_counts_the_phones_it_reached(client, push):
    from app.push import notify_user

    _, riya = signup(client, "riya@example.com", "Riya")
    register_token(client, riya, TOKEN)
    register_token(client, riya, OTHER, muted=["share-status"])
    me = client.get("/auth/me", headers=riya).json()["id"]

    def send(message: PushMessage) -> int:
        maker = client.app.state.sessionmaker
        return client.portal.call(notify_user, maker, push, uuid.UUID(me), message)

    everyday = PushMessage(title="Hi", body="There", url="/today", channel="share-status")
    assert send(everyday) == 1  # the other phone muted it
    push.dead.add(TOKEN)
    assert send(everyday) == 0  # gone: reached nobody
    assert send(PushMessage(title="Late", body="OK?", urgent=True)) == 1  # muted, but urgent


@pytest.mark.parametrize(
    "ended",
    [
        "UPDATE refresh_tokens SET expires_at = now() - interval '1 minute'",  # sign-in ran out
        # Revoked while the phone's registration was still on its way (the row outlived it).
        "UPDATE refresh_tokens SET revoked_at = now()",
    ],
)
def test_a_phone_whose_sign_in_ended_gets_no_push(client, db, push, ended):
    """The phone is signed out (its sign-in expired, or ended as it registered): it must not
    keep showing this account's notifications, urgent ones included."""
    from app.push import notify_user

    _, riya = signup(client, "riya@example.com", "Riya")
    register_token(client, riya, TOKEN)
    me = client.get("/auth/me", headers=riya).json()["id"]
    db.execute(text(ended))
    db.commit()
    maker = client.app.state.sessionmaker
    message = PushMessage(title="Late", body="OK?", urgent=True)
    assert client.portal.call(notify_user, maker, push, uuid.UUID(me), message) == 0
    assert push.outbox == []


def test_a_notice_for_a_phone_whose_sign_in_ended_is_emailed(client, db, push):
    """That phone gets no push (above), so it doesn't count as the app: email instead."""
    from app.email import Email, MemoryMailer
    from app.push import notify_or_email

    _, riya = signup(client, "riya@example.com", "Riya")
    register_token(client, riya, TOKEN)
    me = client.get("/auth/me", headers=riya).json()["id"]
    db.execute(text("UPDATE refresh_tokens SET expires_at = now() - interval '1 minute'"))
    db.commit()
    mailer = MemoryMailer()
    message = PushMessage(title="Hi", body="There", channel="share-status")
    client.portal.call(
        notify_or_email,
        client.app.state.sessionmaker,
        push,
        mailer,
        uuid.UUID(me),
        message,
        lambda user: Email(user.email, "Hi", "There"),
    )
    assert push.outbox == []
    assert [m.to for m in mailer.outbox] == ["riya@example.com"]


def test_a_failed_notice_email_logs_no_address_or_provider_answer(client, push, caplog):
    from app.email import Email
    from app.push import notify_or_email

    class Refusing:
        async def send(self, email: Email) -> None:
            raise RuntimeError(f"Resend answered 422: {email.to} is not allowed")

    _, riya = signup(client, "riya@example.com", "Riya")  # no phone: emailed
    me = client.get("/auth/me", headers=riya).json()["id"]
    client.portal.call(
        notify_or_email,
        client.app.state.sessionmaker,
        push,
        Refusing(),
        uuid.UUID(me),
        PushMessage(title="Hi", body="There", channel="share-status"),
        lambda user: Email(user.email, "Hi", "There"),
    )
    assert f"notice email to user {me} failed (RuntimeError)" in caplog.text
    assert "riya@example.com" not in caplog.text and "Resend answered" not in caplog.text


@dataclasses.dataclass
class PoolWatchingSender(MemoryPushSender):
    """Records how many pool connections are checked out while each send waits on Expo."""

    pool: object = None
    held: list[int] = dataclasses.field(default_factory=list)

    async def send(self, tokens, message):
        self.held.append(self.pool.checkedout())
        return await super().send(tokens, message)


def test_no_database_connection_is_held_while_expo_answers(client, db):
    """A large send takes minutes; holding a pool connection idle in a transaction for that
    long starves the small production pool. Both senders read, let go, send, then write."""
    from app.push import push_devices, push_everyone

    _, riya = signup(client, "riya@example.com", "Riya")
    register_token(client, riya, TOKEN)
    register_token(client, riya, OTHER, draws_updates=True)
    me = uuid.UUID(client.get("/auth/me", headers=riya).json()["id"])
    maker = client.app.state.sessionmaker
    sender = PoolWatchingSender(pool=maker.kw["bind"].pool, dead={OTHER})
    message = PushMessage(title="Hi", body="There", channel="share-status")

    everyone = client.portal.call(
        functools.partial(push_everyone, maker, sender, message, drawn_by_app=True)
    )
    one = client.portal.call(push_devices, maker, sender, me, message)

    assert sender.held == [0, 0, 0]  # two shapes for everyone, then one send for riya
    assert (everyone.devices, everyone.accepted) == (2, 1)
    assert (one.devices, one.accepted) == (1, 1)  # OTHER was deleted as dead
    assert tokens(db) == [(TOKEN, "riya@example.com")]
    tickets = db.execute(text("SELECT count(*) FROM push_tickets")).scalar_one()
    assert tickets == 2  # written after the sends


# ---------- sweep: overdue push + scan retention ----------


def make_late(db, by: str) -> None:
    db.execute(
        text(
            "UPDATE outings SET left_at = now() - interval '3 hours', "
            "expected_return_at = now() - CAST(:by AS interval)"
        ),
        {"by": by},
    )
    db.commit()


def run_sweep(client, push):
    # Alerts go through the outbox, which needs the mailer too (the app always has one).
    state = client.app.state
    return client.portal.call(sweep, state.sessionmaker, state.hub, push, state.mailer)


def test_overdue_students_are_pushed_once(client, db, push):
    _, riya = signup(client, "riya@example.com", "Riya")
    register_token(client, riya)
    due = (datetime.now(UTC) + timedelta(hours=1)).isoformat()
    client.post("/outings", json={"expected_return_at": due}, headers=riya)

    assert run_sweep(client, push).overdue_notified == 0  # not late yet

    make_late(db, "20 minutes")
    assert run_sweep(client, push).overdue_notified == 0  # late, but within the grace period

    make_late(db, "31 minutes")
    assert run_sweep(client, push).overdue_notified == 1
    assert push.outbox[-1][0] == [TOKEN]
    assert push.outbox[-1][1].url == "/today"

    assert run_sweep(client, push).overdue_notified == 0  # never twice
    assert len(push.outbox) == 1


def test_returned_outings_are_never_overdue(client, db, push):
    _, riya = signup(client, "riya@example.com", "Riya")
    register_token(client, riya)
    due = (datetime.now(UTC) + timedelta(hours=1)).isoformat()
    client.post("/outings", json={"expected_return_at": due}, headers=riya)
    client.post("/outings/current/return", headers=riya)
    make_late(db, "2 hours")
    assert run_sweep(client, push).overdue_notified == 0
    assert push.outbox == []


def test_old_scans_are_deleted_after_the_retention_period(client, db, push):
    _, riya = signup(client, "riya@example.com", "Riya")
    for _ in range(3):
        client.post(
            "/gates/scan",
            json={"qr": "garbage", "lat": 30.0, "lng": 78.0, "accuracy_m": 5},
            headers=riya,
        )
    db.execute(
        text(
            "INSERT INTO campus_settings (id, scan_retention_days) VALUES (1, 30) "
            "ON CONFLICT (id) DO UPDATE SET scan_retention_days = 30"
        )
    )
    db.execute(
        text(
            "UPDATE gate_scans SET scanned_at = now() - interval '31 days' "
            "WHERE id IN (SELECT id FROM gate_scans ORDER BY id LIMIT 2)"
        )
    )
    db.commit()
    assert run_sweep(client, push).deleted_scans == 2
    assert db.execute(text("SELECT count(*) FROM gate_scans")).scalar_one() == 1


# ---------- sweep: push receipts ----------


def pushed(client, push, *phones: str) -> None:
    """Riya's phones get one push."""
    from app.push import notify_user

    _, riya = signup(client, "riya@example.com", "Riya")
    for phone in phones:
        register_token(client, riya, phone)
    me = uuid.UUID(client.get("/auth/me", headers=riya).json()["id"])
    message = PushMessage(title="Hi", body="There", urgent=True)
    client.portal.call(notify_user, client.app.state.sessionmaker, push, me, message)


def tickets(db) -> dict[str, str]:
    rows = db.execute(text("SELECT token, id FROM push_tickets"))
    return {token: ticket for token, ticket in rows}


def age_tickets(db, by: str) -> None:
    db.execute(
        text("UPDATE push_tickets SET created_at = now() - CAST(:by AS interval)"), {"by": by}
    )
    db.commit()


def test_accepted_pushes_keep_their_ticket_until_the_receipt(client, db, push):
    pushed(client, push, TOKEN, OTHER)
    stored = tickets(db)
    assert set(stored) == {TOKEN, OTHER}

    run_sweep(client, push)
    assert push.receipt_requests == []  # too early: Expo has no receipt for 15 minutes

    age_tickets(db, "16 minutes")
    push.receipts_by_id[stored[TOKEN]] = {"status": "ok"}
    push.receipts_by_id[stored[OTHER]] = {
        "status": "error",
        "message": "gone",
        "details": {"error": "DeviceNotRegistered"},
    }
    result = run_sweep(client, push).push_receipts
    assert sorted(push.receipt_requests[0]) == sorted(stored.values())
    assert (result.checked, result.delivered, result.pruned) == (2, 1, 1)
    assert tickets(db) == {}  # answered: done with them
    assert [t for t, _ in tokens(db)] == [TOKEN]  # the uninstalled phone is pruned


def test_other_receipt_errors_are_logged_and_keep_the_token(client, db, push, caplog):
    pushed(client, push, TOKEN)
    age_tickets(db, "20 minutes")
    push.receipts_by_id[tickets(db)[TOKEN]] = {
        "status": "error",
        "message": "bad FCM key",
        "details": {"error": "InvalidCredentials"},
    }
    assert run_sweep(client, push).push_receipts.errors == 1
    assert "InvalidCredentials" in caplog.text
    assert [t for t, _ in tokens(db)] == [TOKEN]
    assert tickets(db) == {}


def test_a_missing_receipt_is_asked_again_hourly_then_dropped(client, db, push):
    pushed(client, push, TOKEN)
    age_tickets(db, "16 minutes")
    run_sweep(client, push)
    run_sweep(client, push)
    assert len(push.receipt_requests) == 1  # not asked again every 30 s
    assert set(tickets(db)) == {TOKEN}

    db.execute(text("UPDATE push_tickets SET checked_at = now() - interval '61 minutes'"))
    db.commit()
    run_sweep(client, push)
    assert len(push.receipt_requests) == 2

    age_tickets(db, "25 hours")  # Expo has cleared receipts by now
    assert run_sweep(client, push).push_receipts.expired == 1
    assert tickets(db) == {}
    assert len(push.receipt_requests) == 2


def test_a_failing_receipt_check_keeps_the_tickets_and_the_sweep(client, db, push):
    pushed(client, push, TOKEN)
    age_tickets(db, "16 minutes")

    async def down(ticket_ids):
        raise httpx.ConnectError("push service down")

    push.receipts = down
    result = run_sweep(client, push)
    assert result.push_receipts.checked == 0
    assert set(tickets(db)) == {TOKEN}  # tried again on the next sweep
