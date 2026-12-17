/** A student's own outing calls that more than one screen makes. */
import { api } from "@/lib/api";
import type { RunningLateBody } from "@/lib/running-late";
import type {
  BoardList,
  Correction,
  CorrectionBody,
  HelpFix,
  HelpSent,
  Leave,
  LeaveBody,
  LeaveList,
  Outing,
} from "@/lib/types";

export const student = {
  /** The hostel board: active posts for the student's hostel and every hostel, newest first
   * (at most 30). Anyone but a student, a developer viewing as one included, gets none. */
  board: () => api<BoardList>("/board"),
  /** Mark posts read (1 to 30 ids; 204). Ids the student can't see are ignored. Refused while
   * viewing as another role, so callers skip it then. */
  boardSeen: (ids: number[]) => api<void>("/board/seen", { method: "POST", body: { ids } }),
  /** "Ask the office to call me" while out, for a hostel with no office number (202; 429
   * after 3 in an hour; 404 when not out). */
  callMe: () => api<void>("/outings/current/call-me", { method: "POST" }),
  /** The Help button, after the app confirms: one location fix at most (5 an hour). `session`:
   * the sessionGeneration() read when the student confirmed (see api's `session`). */
  help: (location: HelpFix | null, session: number) =>
    api<HelpSent>("/outings/current/help", {
      method: "POST",
      body: location ? { location } : {},
      session,
    }),
  /** "Running late?": move the due-back time once per outing (15, 30 or 60 minutes). Returns
   * the updated outing; 409 with the reason when it's too late or already used. */
  runningLate: (body: RunningLateBody) =>
    api<Outing>("/outings/current/running-late", { method: "POST", body }),
  /** Ask the hostel office to fix an outing: open, or ended in the last 7 days. Nothing
   * changes until they approve (409 when an ask about it is already waiting). */
  askCorrection: (outingId: string, body: CorrectionBody) =>
    api<Correction>(`/outings/${encodeURIComponent(outingId)}/correction`, {
      method: "POST",
      body,
    }),

  /** Home leave: the open one and the last few closed ones (404 while leave is switched off). */
  leave: () => api<LeaveList>("/leave"),
  /** Book home leave for the hostel's warden to decide (409 when one is already open; 422 with
   * the reason when the dates or the profile don't allow it). `key`: one per booking
   * (request-key.ts), reused on a retry so it books and notifies once. */
  bookLeave: (body: LeaveBody, key?: string) =>
    api<Leave>("/leave", { method: "POST", body, idempotencyKey: key }),
  /** Call off a leave that hasn't started (204; 409 once started or closed). */
  cancelLeave: (id: string) => api<void>(`/leave/${encodeURIComponent(id)}`, { method: "DELETE" }),
  /** "I've left for home": start an approved leave without a gate scan (on one of its days). */
  startLeave: (id: string) =>
    api<Outing>(`/leave/${encodeURIComponent(id)}/start`, { method: "POST" }),
};
