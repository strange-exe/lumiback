"use server";

import { revalidatePath } from "next/cache";

import { pathId } from "@/features/admin/form";
import { istToday } from "@/features/admin/format";
import { bookingDays, LEAVE_OFF, leaveSwitchedOff } from "@/features/home-leave/limits";
import { ApiError, callBackend } from "@/lib/backend";
import { requestKeyFrom } from "@/lib/request-key";
import { accessToken, redirectToSignIn } from "@/lib/session";
import type { FormState } from "@/lib/types";

/** Every action re-checks the session itself (never trust that a page was protected). */
async function tokenOrSignIn(): Promise<string> {
  const token = await accessToken();
  if (!token) return redirectToSignIn();
  return token;
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

/** Runs a call; the backend's refusal comes back as the form's error, in its own words. */
async function run(
  call: () => Promise<unknown>,
  fields?: Record<string, string>,
  notice?: string,
): Promise<FormState> {
  try {
    await call();
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 401) return redirectToSignIn();
      if (leaveSwitchedOff(error.status, error.detail)) {
        // An admin switched leave off after this page loaded: read Today again without it.
        revalidatePath("/", "layout");
        return { error: LEAVE_OFF, fields };
      }
      return { error: error.detail, fields };
    }
    throw error;
  }
  revalidatePath("/home");
  revalidatePath("/history");
  return { error: null, notice };
}

/**
 * Books home leave for the hostel's wardens to decide. The start day and nights become the
 * IST days the API takes; it checks every limit again (and the emergency contact and hostel).
 * A retry with the same request key gets the first answer, with no second booking.
 */
export async function bookLeave(_: FormState, form: FormData): Promise<FormState> {
  const token = await tokenOrSignIn();
  const fields = {
    start: text(form, "start"),
    nights: text(form, "nights"),
    destination: text(form, "destination"),
    reason: text(form, "reason"),
    parent_knows: form.get("parent_knows") === "on" ? "on" : "",
  };
  const days = bookingDays(fields, istToday());
  if ("error" in days) return { error: days.error, fields };
  if (!fields.destination) return { error: "Say where you're going.", fields };
  if (!fields.parent_knows) {
    return { error: "Tick the box once a parent or guardian knows you're going.", fields };
  }
  return run(
    () =>
      callBackend("/leave", {
        method: "POST",
        token,
        idempotencyKey: requestKeyFrom(form),
        body: {
          ...days,
          destination: fields.destination,
          reason: fields.reason || null,
          parent_knows: true,
        },
      }),
    fields,
    "Sent. Your hostel's wardens will decide; this page shows it when they do.",
  );
}

/** Calls off a leave that hasn't started (waiting or booked). */
export async function cancelLeave(_: FormState, form: FormData): Promise<FormState> {
  const token = await tokenOrSignIn();
  const id = text(form, "leave_id");
  return run(
    () => callBackend(`/leave/${pathId(id)}`, { method: "DELETE", token }),
    undefined,
    "Leave cancelled.",
  );
}

/** "I've left for home": starts an approved leave on one of its days without a gate scan. */
export async function startLeave(_: FormState, form: FormData): Promise<FormState> {
  const token = await tokenOrSignIn();
  const id = text(form, "leave_id");
  return run(() => callBackend(`/leave/${pathId(id)}/start`, { method: "POST", token }));
}
