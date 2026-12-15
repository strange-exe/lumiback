"""Download my data: everything Lumiback keeps about the signed-in person, as JSON.

Only their own records, and only what they can already see in the app about other people: the
names of their share's viewers (as in the viewer history), the gate names, their hostel's name.
Never staff user ids, other people's emails, or anything secret (password hash, refresh tokens,
push tokens, guest tokens, code hashes).
"""

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.models import (
    AccessLog,
    BoardPost,
    BoardPostAudience,
    BoardPostSeen,
    Contact,
    ErrorReport,
    Escalation,
    EscalationCall,
    Gate,
    GateScan,
    HelpRequest,
    HomeLeave,
    Hostel,
    Location,
    Outing,
    OutingRequest,
    PushToken,
    ShareSession,
    ShareViewer,
    User,
    ViewerStatus,
)

FORMAT_VERSION = 1


def _viewer_name(viewer: ShareViewer | None, user_name: str | None, admin_name: str | None) -> str:
    """The same names the sharer sees in their viewer history."""
    if viewer is None:
        return f"{admin_name or 'An admin'} (hostel office)"
    if viewer.viewer_user_id:
        return user_name or "Deleted account"
    return viewer.guest_label or "Guest"


async def _gate_names(session: AsyncSession) -> dict[uuid.UUID, str]:
    return {i: n for i, n in (await session.execute(select(Gate.id, Gate.name))).all()}


async def _hostel_names(session: AsyncSession) -> dict[uuid.UUID, str]:
    return {i: n for i, n in (await session.execute(select(Hostel.id, Hostel.name))).all()}


async def export_user(session: AsyncSession, user: User) -> dict[str, Any]:
    gates = await _gate_names(session)
    hostels = await _hostel_names(session)

    def gate(gate_id: uuid.UUID | None) -> str | None:
        return gates.get(gate_id) if gate_id else None

    def hostel(hostel_id: uuid.UUID | None) -> str | None:
        return hostels.get(hostel_id) if hostel_id else None

    escalations = {
        e.outing_id: e
        for e in (
            await session.scalars(
                select(Escalation)
                .join(Outing, Outing.id == Escalation.outing_id)
                .where(Outing.student_id == user.id)
            )
        )
    }
    # The calls the office logged following up a late return: when and what came of it. Who
    # called and their note stay with the office, like the escalation's own note.
    calls: dict[uuid.UUID, list[dict[str, Any]]] = {}
    for outing_id, c in await session.execute(
        select(Escalation.outing_id, EscalationCall)
        .join(EscalationCall, EscalationCall.escalation_id == Escalation.id)
        .join(Outing, Outing.id == Escalation.outing_id)
        .where(Outing.student_id == user.id)
        .order_by(EscalationCall.at)
    ):
        calls.setdefault(outing_id, []).append({"at": c.at, "outcome": c.outcome.value})
    # Help presses: when, where (the one fix, kept a day) and when the office handled it; the
    # handler and their note stay with the office.
    help_requests = [
        {
            "id": h.id,
            "created_at": h.created_at,
            "outing_id": h.outing_id,
            "hostel": hostel(h.hostel_id),
            "lat": h.lat,
            "lng": h.lng,
            "accuracy_m": h.accuracy_m,
            "mocked": h.mocked,
            "handled_at": h.handled_at,
        }
        for h in await session.scalars(
            select(HelpRequest)
            .where(HelpRequest.student_id == user.id)
            .order_by(HelpRequest.created_at)
        )
    ]
    outings = [
        {
            "id": o.id,
            "left_at": o.left_at,
            "expected_return_at": o.expected_return_at,
            "returned_at": o.returned_at,
            "destination": o.destination,
            "purpose": o.purpose,
            "hostel": hostel(o.hostel_id),
            "out_via": o.out_via.value,
            "out_gate": gate(o.out_gate_id),
            "in_via": o.in_via.value if o.in_via else None,
            "in_gate": gate(o.in_gate_id),
            "request_id": o.request_id,
            # Kept only while their emergency contact follows this outing (safe return).
            "safe_return_email": o.safe_return_email,
            # Running late: the time before the move, by how much, why, and when they said so.
            "original_return_at": o.original_return_at,
            "running_late_minutes": o.running_late_minutes,
            "running_late_reason": o.running_late_reason,
            "running_late_at": o.running_late_at,
            "late_alert_sent_at": o.overdue_notified_at,
            "late_reply": o.late_reply.value if o.late_reply else None,
            "late_replied_at": o.late_replied_at,
            # The fact of a follow-up and when; the office's own note stays with the office.
            "escalated_at": escalations[o.id].created_at if o.id in escalations else None,
            "escalation_resolved_at": (
                escalations[o.id].resolved_at if o.id in escalations else None
            ),
            "escalation_calls": calls.get(o.id, []),
        }
        for o in await session.scalars(
            select(Outing).where(Outing.student_id == user.id).order_by(Outing.left_at)
        )
    ]
    requests = [
        {
            "id": r.id,
            "day": r.day,
            "purpose": r.purpose,
            "phone": r.phone,
            "emergency_name": r.emergency_name,
            "emergency_relation": r.emergency_relation,
            "emergency_phone": r.emergency_phone,
            "requested_minutes": r.requested_minutes,
            "status": r.status.value,
            "decided_at": r.decided_at,
            "note": r.note,
            "created_at": r.created_at,
        }
        for r in await session.scalars(
            select(OutingRequest)
            .where(OutingRequest.student_id == user.id)
            .order_by(OutingRequest.created_at)
        )
    ]
    # Home leave: their bookings and what came of them, the office's note (the student was
    # told it) and whether the decider called their parent; who decided or moved the end day
    # stays with the office.
    home_leaves = [
        {
            "id": leave.id,
            "start_day": leave.start_day,
            "end_day": leave.end_day,
            "original_end_day": leave.original_end_day,
            "destination": leave.destination,
            "reason": leave.reason,
            "hostel": hostel(leave.hostel_id),
            "parent_knows_at": leave.parent_knows_at,
            "status": leave.status.value,
            "decided_at": leave.decided_at,
            "note": leave.note,
            "called_parent": leave.called_parent,
            "end_changed_at": leave.end_changed_at,
            "outing_id": outing_id,
            "closed_at": leave.closed_at,
            "created_at": leave.created_at,
        }
        for leave, outing_id in await session.execute(
            select(HomeLeave, Outing.id)
            .outerjoin(Outing, Outing.home_leave_id == HomeLeave.id)
            .where(HomeLeave.student_id == user.id)
            .order_by(HomeLeave.created_at)
        )
    ]

    shares = list(
        await session.scalars(
            select(ShareSession)
            .where(ShareSession.sharer_id == user.id)
            .order_by(ShareSession.created_at)
        )
    )
    share_ids = [s.id for s in shares]
    viewer_user = aliased(User)
    viewers: dict[uuid.UUID, list[dict[str, Any]]] = {i: [] for i in share_ids}
    for v, name in await session.execute(
        select(ShareViewer, viewer_user.name)
        .outerjoin(viewer_user, viewer_user.id == ShareViewer.viewer_user_id)
        .where(ShareViewer.session_id.in_(share_ids))
        .order_by(ShareViewer.requested_at)
    ):
        viewers[v.session_id].append(
            {
                "name": _viewer_name(v, name, None),
                "kind": "user" if v.viewer_user_id else "guest",
                "contact": v.is_contact,  # the safe-return contact, as the server marked it
                "status": v.status.value,
                "requested_at": v.requested_at,
                "granted_at": v.granted_at,
                "revoked_at": v.revoked_at,
            }
        )
    admin = aliased(User)
    views: dict[uuid.UUID, list[dict[str, Any]]] = {i: [] for i in share_ids}
    for entry, v, name, admin_name in await session.execute(
        select(AccessLog, ShareViewer, viewer_user.name, admin.name)
        .outerjoin(ShareViewer, ShareViewer.id == AccessLog.viewer_id)
        .outerjoin(viewer_user, viewer_user.id == ShareViewer.viewer_user_id)
        .outerjoin(admin, admin.id == AccessLog.admin_id)
        .where(AccessLog.session_id.in_(share_ids))
        .order_by(AccessLog.viewed_at, AccessLog.id)
    ):
        views[entry.session_id].append(
            {
                "viewer_name": _viewer_name(v, name, admin_name),
                "kind": "admin" if v is None else ("user" if v.viewer_user_id else "guest"),
                "contact": v is not None and v.is_contact,
                "channel": entry.channel.value,
                "viewed_at": entry.viewed_at,
            }
        )
    locations: dict[uuid.UUID, list[dict[str, Any]]] = {i: [] for i in share_ids}
    for loc in await session.scalars(select(Location).where(Location.session_id.in_(share_ids))):
        locations[loc.session_id].append(
            {
                "lat": loc.lat,
                "lng": loc.lng,
                "accuracy_m": loc.accuracy_m,
                "mocked": loc.mocked,
                "recorded_at": loc.recorded_at,
            }
        )
    share_sessions = [
        {
            "id": s.id,
            "source": s.source.value,
            "ends_when": s.ends_when.value,
            "status": s.status.value,
            "created_at": s.created_at,
            "ends_at": s.ends_at,
            "ended_at": s.ended_at,
            "ended_reason": s.ended_reason,
            "latest_location": locations[s.id],  # only while the share is live
            "viewers": viewers[s.id],
            "viewed_by": views[s.id],
        }
        for s in shares
    ]

    sharer = aliased(User)
    watching = [
        {
            "sharer_name": name,
            "status": v.status.value,
            # Only a granted viewer was shown the share; a pending or revoked one wasn't (or
            # isn't any more), so the sharer's activity isn't disclosed to them.
            "share_started_at": started if v.status is ViewerStatus.GRANTED else None,
            "requested_at": v.requested_at,
            "granted_at": v.granted_at,
            "revoked_at": v.revoked_at,
        }
        for v, name, started in await session.execute(
            select(ShareViewer, sharer.name, ShareSession.created_at)
            .join(ShareSession, ShareSession.id == ShareViewer.session_id)
            .join(sharer, sharer.id == ShareSession.sharer_id)
            .where(ShareViewer.viewer_user_id == user.id)
            .order_by(ShareViewer.requested_at)
        )
    ]

    contacts = [
        {
            "email": c.contact_email,
            "status": c.status.value,
            "created_at": c.created_at,
            "accepted_at": c.accepted_at,
        }
        for c in await session.scalars(
            select(Contact).where(Contact.owner_id == user.id).order_by(Contact.created_at)
        )
    ]
    scans = [
        {
            "gate": gate(s.gate_id),
            "direction": s.direction.value,
            "result": s.result.value,
            "distance_m": s.distance_m,
            "accuracy_m": s.accuracy_m,
            "outing_id": s.outing_id,
            "scanned_at": s.scanned_at,
        }
        for s in await session.scalars(
            select(GateScan).where(GateScan.user_id == user.id).order_by(GateScan.scanned_at)
        )
    ]
    # Error reports whose latest report came from their session (scrubbed when received).
    error_reports = [
        {
            "message": e.message,
            "page": e.route,
            "platform": e.platform,
            "app_version": e.app_version,
            "first_seen_at": e.first_seen_at,
            "last_seen_at": e.last_seen_at,
        }
        for e in await session.scalars(
            select(ErrorReport)
            .where(ErrorReport.last_user_id == user.id)
            .order_by(ErrorReport.last_seen_at)
        )
    ]
    # Hostel board posts they opened: what and which kind only (the text was the office's).
    board_seen = [
        {"title": title, "category": category.value}
        for title, category in await session.execute(
            select(BoardPost.title, BoardPost.category)
            .join(BoardPostSeen, BoardPostSeen.post_id == BoardPost.id)
            .where(BoardPostSeen.user_id == user.id)
            .order_by(BoardPost.created_at, BoardPost.id)
        )
    ]
    # Hostel board posts that were for them when sent (the group seen counts are over).
    board_for_you = [
        {"title": title, "category": category.value}
        for title, category in await session.execute(
            select(BoardPost.title, BoardPost.category)
            .join(BoardPostAudience, BoardPostAudience.post_id == BoardPost.id)
            .where(BoardPostAudience.user_id == user.id)
            .order_by(BoardPost.created_at, BoardPost.id)
        )
    ]
    devices = [
        {
            "platform": t.platform,
            "muted_channels": list(t.muted),
            "created_at": t.created_at,
            "last_seen_at": t.last_seen_at,
        }
        for t in await session.scalars(
            select(PushToken).where(PushToken.user_id == user.id).order_by(PushToken.created_at)
        )
    ]

    return {
        "format": "lumiback-export",
        "version": FORMAT_VERSION,
        "exported_at": datetime.now(UTC),
        "account": {
            "id": user.id,
            "name": user.name,
            "email": user.email,
            "roll_no": user.roll_no,
            "role": user.role.value,
            "email_verified_at": user.email_verified_at,
            "email_changed_at": user.email_changed_at,
            "created_at": user.created_at,
        },
        "profile": {
            "hostel": hostel(user.hostel_id),
            "hostel_at_sign_up": user.hostel,
            "phone": user.phone,
            "emergency_name": user.emergency_name,
            "emergency_relation": user.emergency_relation,
            "emergency_phone": user.emergency_phone,
            "emergency_email": user.emergency_email,
        },
        "contacts": contacts,
        "outings": outings,
        "outing_requests": requests,
        "home_leaves": home_leaves,
        "help_requests": help_requests,
        "share_sessions": share_sessions,
        "shares_watched": watching,
        "gate_scans": scans,
        "push_devices": devices,
        "error_reports": error_reports,
        "board_posts_seen": board_seen,
        "board_posts_for_you": board_for_you,
    }
