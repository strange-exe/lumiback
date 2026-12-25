"use server";

import { revalidatePath } from "next/cache";

import { attempt, pathId, text, tokenOrSignIn } from "@/features/admin/form";
import { istToday } from "@/features/admin/format";
import { endDayError, LEAVE_OFF, leaveSwitchedOff } from "@/features/home-leave/limits";
import { ApiError, callBackend } from "@/lib/backend";
import type { FormState } from "@/lib/types";

function refreshLeave(): void {
  revalidatePath("/admin/leave");
  revalidatePath("/admin"); // the Register's counts and its On leave list
}

/**
 * A leave call for `attempt`. If an admin switched leave off after the page loaded, the API's
 * bare "Not Found" becomes plain words, and the office is read again so the Leave tab and page go.
 */
async function leaveCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof ApiError && leaveSwitchedOff(error.status, error.detail)) {
      revalidatePath("/", "layout");
      throw new ApiError(404, LEAVE_OFF);
    }
    throw error;
  }
}

/**
 * Approves or declines a waiting home leave, with an optional "called parent" tick (recorded
 * in the audit log). Declining needs a note for the student.
 */
export async function decideLeave(_: FormState, form: FormData): Promise<FormState> {
  const token = await tokenOrSignIn();
  const id = text(form, "leave_id");
  const approve = text(form, "decision") === "approve";
  const note = text(form, "note");
  const calledParent = form.get("called_parent") === "on";
  const fields = { note, called_parent: calledParent ? "on" : "" };
  if (!approve && !note) {
    return { error: "Say why, so the student knows what to do.", fields };
  }
  const result = await attempt(
    () =>
      leaveCall(() =>
        callBackend(`/admin/leave/${pathId(id)}/decision`, {
          method: "POST",
          token,
          body: { approve, note: note || null, called_parent: calledParent },
        }),
      ),
    fields, // keep what they typed when the backend refuses
  );
  if ("error" in result) return result.error;
  refreshLeave();
  return { error: null, notice: approve ? "Approved." : "Declined." };
}

/**
 * Moves an approved leave's return day (the student phoned the office). Once away, the late
 * alert runs from the new time. The server checks the limits again.
 */
export async function changeLeaveEnd(_: FormState, form: FormData): Promise<FormState> {
  const token = await tokenOrSignIn();
  const id = text(form, "leave_id");
  const fields = { end_day: text(form, "end_day"), note: text(form, "note") };
  const problem = endDayError(
    text(form, "start_day"),
    fields.end_day,
    istToday(),
    text(form, "away") === "1",
  );
  if (problem) return { error: problem, fields };
  const result = await attempt(
    () =>
      leaveCall(() =>
        callBackend(`/admin/leave/${pathId(id)}/end-day`, {
          method: "POST",
          token,
          body: { end_day: fields.end_day, note: fields.note || null },
        }),
      ),
    fields,
  );
  if ("error" in result) return result.error;
  refreshLeave();
  return { error: null, notice: "Return day changed. The student has been told." };
}
