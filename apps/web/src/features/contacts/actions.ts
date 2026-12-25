"use server";

import { emailError } from "@/features/contacts/model";
import type { Result } from "@/features/share/actions";
import { ApiError, callBackend } from "@/lib/backend";
import { MISSING_ITEM } from "@/lib/ids";
import { isUuid } from "@/lib/route";
import { accessToken, redirectToSignIn } from "@/lib/session";
import type { Contacts } from "@/lib/types";

/**
 * Does one write, then returns the lists fresh from GET /contacts: the invite's 202 body is not
 * read (callBackend gives undefined for 202 and 204), and every write can change both lists.
 */
async function writeThenList(
  path: string,
  method: "POST" | "DELETE",
  body?: unknown,
): Promise<Result<Contacts>> {
  const token = await accessToken();
  if (!token) return redirectToSignIn();
  try {
    await callBackend<void>(path, { method, token, body });
    return { ok: true, data: await callBackend<Contacts>("/contacts", { token }) };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 401) return redirectToSignIn();
      return { ok: false, error: error.detail };
    }
    throw error;
  }
}

export async function inviteContact(email: string): Promise<Result<Contacts>> {
  const problem = emailError(email);
  if (problem) return { ok: false, error: problem };
  return writeThenList("/contacts", "POST", { email: email.trim() });
}

export async function acceptContact(id: string): Promise<Result<Contacts>> {
  if (!isUuid(id)) return { ok: false, error: MISSING_ITEM };
  return writeThenList(`/contacts/${id}/accept`, "POST");
}

/** Remove someone I invited, leave someone's list, or decline an invite: all the same route. */
export async function removeContact(id: string): Promise<Result<Contacts>> {
  if (!isUuid(id)) return { ok: false, error: MISSING_ITEM };
  return writeThenList(`/contacts/${id}`, "DELETE");
}
