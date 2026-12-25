/**
 * Share contacts: people a student can pick when they start a live share, so those people can
 * follow at once with no code. One-directional: an accepted contact lets the inviter share with
 * them, never the other way round. The pure rules behind Profile > Share contacts and the
 * "Share with" block of the Start card. Backend: backend/app/api/contacts.py; the copy is the
 * same on the web.
 */
import { ApiError } from "@/lib/api";
import { looksLikeEmail } from "@/lib/form-errors";
import type { Contacts, IncomingContact, OutgoingContact } from "@/lib/types";

/** A share takes at most this many picked people (backend SessionCreateIn.viewer_user_ids). */
export const MAX_PICKED = 20;

/** The server's 422 when a picked person is no longer an accepted contact. */
export const NOT_YOUR_CONTACTS = "You can only share with your accepted contacts";

export const COPY = {
  title: "Share contacts",
  intro:
    "People you can pick when you share your location. They see it only when you pick them for a share, and only until it ends.",
  emailLabel: "Their Lumiback email",
  send: "Send invite",
  sending: "Sending…",
  saved: "Invite saved. If they use Lumiback, they'll see it there.",
  badEmail: "Enter their full email address.",
  invitesTitle: "Invites for you",
  outgoingTitle: "People you can share with",
  incomingTitle: "People who can share with you",
  invited: "Wants to be able to share their location with you.",
  invitedNote: "Accepting does not share your location with them.",
  accept: "Accept",
  decline: "Decline",
  outgoingAccepted: "Can be picked when you share",
  outgoingPending: "Invite sent. Waiting for them to accept.",
  incomingAccepted: "Can share their location with you",
  remove: "Remove",
  keep: "Keep",
  outgoingEmpty: "Nobody yet. Invite someone with their Lumiback email.",
  incomingEmpty: "Nobody has added you yet.",
  pickerLegend: "Share with (optional)",
  pickerHelp: "They can see you as soon as you start. Anyone else needs a code and your approval.",
  pickerLink: "Manage share contacts",
  pickerEmpty: "No share contacts yet.",
  pickerAdd: "Add one",
  pickerLoading: "Loading your share contacts…",
  pickerFailed: "Couldn't load your share contacts. You can still share with a code.",
  loadFailed: "Couldn't load your share contacts",
  tooMany: `You can pick up to ${MAX_PICKED} people.`,
} as const;

/** The three lists the screen shows. "Invites for you" is hidden when empty. */
export function sections(contacts: Contacts): {
  invites: IncomingContact[];
  outgoing: OutgoingContact[];
  incoming: IncomingContact[];
} {
  return {
    invites: contacts.incoming.filter((c) => c.status === "pending"),
    outgoing: contacts.outgoing,
    incoming: contacts.incoming.filter((c) => c.status === "accepted"),
  };
}

function waiting(contacts: Contacts): string | null {
  const m = contacts.incoming.filter((c) => c.status === "pending").length;
  if (m === 0) return null;
  return m === 1 ? "1 invite waiting" : `${m} invites waiting`;
}

/** Profile's row detail: "3 people · 1 invite waiting". People counts accepted outgoing. */
export function contactsLine(contacts: Contacts): string {
  const n = contacts.outgoing.filter((c) => c.status === "accepted").length;
  const people = n === 0 ? "Nobody yet" : n === 1 ? "1 person" : `${n} people`;
  const invites = waiting(contacts);
  return invites ? `${people} · ${invites}` : people;
}

/** The Start card's link to Share contacts, with the invites waiting. */
export function pickerLink(contacts: Contacts): string {
  const invites = waiting(contacts);
  return invites ? `${COPY.pickerLink} · ${invites}` : COPY.pickerLink;
}

/** An accepted contact by their account's name; a pending invite by the address invited. */
export function contactName(row: OutgoingContact | IncomingContact): string {
  if ("owner" in row) return row.owner.name;
  return row.person?.name ?? row.email;
}

/** The question before removing an accepted contact, in either direction: the sheet's title,
 * then what happens. */
export function removeQuestion(row: OutgoingContact | IncomingContact): {
  title: string;
  body: string;
} {
  return {
    title: `Remove ${contactName(row)}?`,
    body:
      "owner" in row
        ? "You stop following any share of theirs, and they can no longer pick you. They are not told."
        : "They lose access to any share you are running now. You can invite them again later.",
  };
}

/** A first check before sending an invite; the server checks the domain and the rest. */
export function checkInviteEmail(typed: string): { email: string } | { error: string } {
  const email = typed.trim();
  return looksLikeEmail(email) ? { email } : { error: COPY.badEmail };
}

/** Who can be ticked when starting: accepted contacts, by account id (never the contact id). */
export function pickable(contacts: Contacts): { id: string; name: string }[] {
  return contacts.outgoing.flatMap((c) =>
    c.status === "accepted" && c.person ? [{ id: c.person.id, name: c.person.name }] : [],
  );
}

/** Tick or untick one person, at most MAX_PICKED at once. */
export function togglePicked(
  picked: string[],
  id: string,
): { picked: string[]; error: string | null } {
  if (picked.includes(id)) return { picked: picked.filter((p) => p !== id), error: null };
  if (picked.length >= MAX_PICKED) return { picked, error: COPY.tooMany };
  return { picked: [...picked, id], error: null };
}

/** The ticks that still name an accepted contact (one may have been removed since). */
export function keepAccepted(picked: string[], contacts: Contacts | undefined): string[] {
  if (!contacts) return [];
  const ids = new Set(pickable(contacts).map((p) => p.id));
  return picked.filter((id) => ids.has(id));
}

/** POST /sessions for a share started on this phone: viewer ids only when someone is picked. */
export function startBody(
  minutes: number,
  picked: string[],
): { source: "app"; duration_minutes: number; viewer_user_ids?: string[] } {
  return picked.length > 0
    ? { source: "app", duration_minutes: minutes, viewer_user_ids: picked }
    : { source: "app", duration_minutes: minutes };
}

/** The server refused a pick: someone is no longer a contact. Untick everyone and reload. */
export function refusedContacts(error: unknown): boolean {
  return error instanceof ApiError && error.status === 422 && error.detail === NOT_YOUR_CONTACTS;
}
