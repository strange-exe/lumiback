"use server";

import { emailError, listOrNull } from "@/features/contacts/model";
import type { Result } from "@/features/share/actions";
import { ApiError, callBackend } from "@/lib/backend";
import { MISSING_ITEM } from "@/lib/ids";
import { isUuid } from "@/lib/route";
import { accessToken, redirectToSignIn } from "@/lib/session";
import type { Contacts } from "@/lib/types";

/**
 * Does one write, then returns the lists fresh from GET /contacts: the invite's 202 body is not
 * read (callBackend gives undefined for 202 and 204), and every write can change both lists.
 * `data` is null when the write worked but the lists couldn't load again.
 */
async function writeThenList(
  path: string,
  method: "POST" | "DELETE",
  body?: unknown,
): Promise<Result<Contacts | null>> {
  const token = await accessToken();
  if (!token) return redirectToSignIn();
  try {
    await callBackend<void>(path, { method, token, body });
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 401) return redirectToSignIn();
      return { ok: false, error: error.detail };
    }
    throw error;
  }
  const signedOut = (error: unknown) => error instanceof ApiError && error.status === 401;
  try {
    const lists = await listOrNull(() => callBackend<Contacts>("/contacts", { token }), signedOut);
    return { ok: true, data: lists };
  } catch (error) {
    if (signedOut(error)) return redirectToSignIn();
    throw error;
  }
}

export async function inviteContact(email: string): Promise<Result<Contacts | null>> {
  const problem = emailError(email);
  if (problem) return { ok: false, error: problem };
  return writeThenList("/contacts", "POST", { email: email.trim() });
}

export async function acceptContact(id: string): Promise<Result<Contacts | null>> {
  if (!isUuid(id)) return { ok: false, error: MISSING_ITEM };
  return writeThenList(`/contacts/${id}/accept`, "POST");
}

/** Remove someone I invited, leave someone's list, or decline an invite: all the same route. */
export async function removeContact(id: string): Promise<Result<Contacts | null>> {
  if (!isUuid(id)) return { ok: false, error: MISSING_ITEM };
  return writeThenList(`/contacts/${id}`, "DELETE");
}
