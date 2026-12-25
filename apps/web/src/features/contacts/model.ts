import { isUuid } from "../../lib/ids.ts";
import type { Contacts, IncomingContact, OutgoingContact } from "../../lib/types.ts";

/**
 * Share contacts as the page and the share picker show them. The server decides who is a
 * contact (backend/app/api/contacts.py); these only sort the lists, word the counts and catch a
 * mistake before a round trip. Pure, so `node --test` can load it.
 */

/** A share takes at most 20 viewer ids (backend SessionCreateIn). */
export const MAX_PICK = 20;
export const TOO_MANY = "You can pick up to 20 people.";
export const BAD_EMAIL = "Enter their full email address.";
/** The API's refusal when a picked person is no longer an accepted contact. */
export const NOT_CONTACTS = "You can only share with your accepted contacts";

/** Someone the student can tick when starting a share: their account id and name. */
export interface Pickable {
  id: string;
  name: string;
}

/** The page's three lists: invites waiting for me, people I can share with, people who can share with me. */
export function sections(contacts: Contacts): {
  invites: IncomingContact[];
  mine: OutgoingContact[];
  theirs: IncomingContact[];
} {
  return {
    invites: contacts.incoming.filter((c) => c.status === "pending"),
    mine: contacts.outgoing,
    theirs: contacts.incoming.filter((c) => c.status === "accepted"),
  };
}

/** The link row's detail: accepted people I can share with, then invites waiting for me. */
export function summary(contacts: Contacts): string {
  const n = contacts.outgoing.filter((c) => c.status === "accepted").length;
  const m = contacts.incoming.filter((c) => c.status === "pending").length;
  const people = n === 0 ? "Nobody yet" : n === 1 ? "1 person" : `${n} people`;
  if (m === 0) return people;
  return `${people} · ${m === 1 ? "1 invite waiting" : `${m} invites waiting`}`;
}

/** An accepted row is the person's own name; a pending one is only the address invited. */
export function outgoingName(contact: OutgoingContact): string {
  return contact.person?.name ?? contact.email;
}

/** Accepted contacts, by account id (what POST /sessions takes, never a contact id). */
export function pickable(contacts: Contacts): Pickable[] {
  return contacts.outgoing.flatMap((c) =>
    c.status === "accepted" && c.person ? [{ id: c.person.id, name: c.person.name }] : [],
  );
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The sentence to show for an address that can't be an email, else null. */
export function emailError(email: string): string | null {
  return EMAIL.test(email.trim()) ? null : BAD_EMAIL;
}

/** Tick or untick one person; a 21st tick is refused with the reason. */
export function toggle(ids: string[], id: string): { ids: string[]; error: string | null } {
  if (ids.includes(id)) return { ids: ids.filter((x) => x !== id), error: null };
  if (ids.length >= MAX_PICK) return { ids, error: TOO_MANY };
  return { ids: [...ids, id], error: null };
}

/**
 * Why these picked ids can't be sent, else null. Anything but an account id (UUID) can't be an
 * accepted contact, so it reads as the API's own refusal, which clears the ticks and reloads.
 */
export function viewerIdsError(ids: unknown): string | null {
  // Checked at run time: a server action can be called with any arguments.
  if (!Array.isArray(ids) || !ids.every(isUuid)) return NOT_CONTACTS;
  return ids.length > MAX_PICK ? TOO_MANY : null;
}

/**
 * The lists after a write that worked: a failed reload must not read as a failed write, so it
 * gives null (the page then says the lists couldn't load) instead of throwing. An error `passOn`
 * picks out (a 401, which must send the person to sign in) is thrown again.
 */
export async function listOrNull<T>(
  list: () => Promise<T>,
  passOn: (error: unknown) => boolean = () => false,
): Promise<T | null> {
  try {
    return await list();
  } catch (error) {
    if (passOn(error)) throw error;
    return null;
  }
}

/** The ticked people who can still be picked (the list may have changed since they were ticked). */
export function picked(ids: string[], list: Pickable[]): string[] {
  return ids.filter((id) => list.some((p) => p.id === id));
}
