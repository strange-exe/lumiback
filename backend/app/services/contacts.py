"""Share contact notices: the invitee is told of an invite (N1), the owner of an acceptance (N2).

Both are queued in the caller's transaction (services/outbox.py) and sent after it commits.
The invite notice goes only to an active, verified account with the invited address: an
address without one gets nothing, and the inviter's answer never shows which it was. Its key
names the pair, and sent rows are kept 7 days (outbox.KEEP_DONE), so a repeat invite, or a new
one after a decline, tells the invitee at most once in 7 days.
"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.email_templates import contact_invite_email
from app.models import OutboxMode, User
from app.push import DAY, PushMessage
from app.services import outbox

CHANNEL = "share-status"  # the app's "Sharing and requests" switch


async def invited(
    session: AsyncSession, owner: User, contact_id: uuid.UUID, email: str, web_url: str
) -> int | None:
    """N1, for an invite this request just created. Returns the outbox id, if one was queued."""
    invitee = await session.scalar(
        select(User).where(
            User.email == email,
            User.deactivated_at.is_(None),
            User.email_verified_at.is_not(None),
        )
    )
    if invitee is None or invitee.id == owner.id:
        return None
    return await outbox.enqueue(
        session,
        key=f"contact-invite:{owner.id}:{invitee.id}",
        kind="contact_invite",
        mode=OutboxMode.PUSH_OR_EMAIL,
        user_id=invitee.id,
        push=PushMessage(
            title=f"Share contact invite: {owner.name}",
            body=(
                "They want to be able to share their location with you. "
                "Open Share contacts in Lumiback to answer."
            ),
            url="/profile/contacts",
            channel=CHANNEL,
            tag=f"contact-invite:{contact_id}",
            ttl=DAY,
        ),
        email=contact_invite_email(to=invitee.email, owner=owner.name, web_url=web_url),
    )


async def accepted(
    session: AsyncSession, contact_id: uuid.UUID, owner_id: uuid.UUID, invitee: User
) -> int | None:
    """N2: the owner can now pick the invitee. A push only: without the app, nothing."""
    return await outbox.enqueue(
        session,
        key=f"contact-accepted:{contact_id}",
        kind="contact_accepted",
        mode=OutboxMode.PUSH,
        user_id=owner_id,
        push=PushMessage(
            title=f"{invitee.name} accepted your invite",
            body="You can now pick them when you share your location.",
            url="/live",
            channel=CHANNEL,
            tag=f"contact-accepted:{contact_id}",
            ttl=DAY,
        ),
    )
