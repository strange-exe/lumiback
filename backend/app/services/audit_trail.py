"""Writing the admin audit log (admin_audit), kept apart from services/admin.py so any service
can record an action without importing the whole admin module (gates.py did, and admin.py
imports gates.py: an import cycle that stopped the API starting). admin.py re-exports these."""

from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AdminAudit, User

AUDIT_TARGET_MAX = 160  # admin_audit.target's length: longer targets are cut there


def audit(session: AsyncSession, actor: User, action: str, target: str) -> None:
    session.add(AdminAudit(actor_id=actor.id, action=action, target=target[:AUDIT_TARGET_MAX]))


def shorten(value: str, room: int) -> str:
    """`value` in at most `room` characters (never under 4): cut, ending in "..."."""
    room = max(room, 4)
    return value if len(value) <= room else value[: room - 3] + "..."


def fit_pair(a: str, b: str, room: int) -> tuple[str, str]:
    """Two free-text values (a name before and after) shortened to share `room` characters:
    a short one keeps its length and the other gets the rest."""
    if len(a) + len(b) <= room:
        return a, b
    half = room // 2
    if len(a) <= half:
        return a, shorten(b, room - len(a))
    if len(b) <= half:
        return shorten(a, room - len(b)), b
    return shorten(a, half), shorten(b, room - half)
