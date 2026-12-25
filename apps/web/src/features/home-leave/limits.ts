import type { LeaveList, LeaveOut, LeaveView } from "../../lib/types.ts";
import { beforeCursor } from "../admin/lists.ts";
import { formatDay } from "../outings/time.ts";

/**
 * Home leave's limits and words, as students and the hostel office see them. The server
 * decides (backend/app/services/home_leave.py); these only offer the right choices and catch a
 * mistake before a round trip. Days are IST calendar days ("YYYY-MM-DD"); nothing here reads
 * the clock: callers pass today (features/admin/format.ts istToday). Pure, so `node --test`
 * can load it.
 */

export const MAX_NIGHTS = 15;
export const MAX_AHEAD_DAYS = 30;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

/** Whole days since the epoch for a real calendar day ("2026-02-30" is not one), else null. */
function dayNumber(day: string): number | null {
  const match = DAY.exec(day);
  if (!match) return null;
  const [y, m, d] = match.slice(1).map(Number);
  const ms = Date.UTC(y, m - 1, d);
  const check = new Date(ms);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    return null;
  }
  return ms / DAY_MS;
}

function fromNumber(n: number): string {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

/** `day` moved by `n` calendar days (UTC arithmetic, so no daylight saving can shift it). */
export function addDays(day: string, n: number): string {
  const start = dayNumber(day);
  if (start === null) throw new RangeError(`Not a calendar day: ${day}`);
  return fromNumber(start + n);
}

/** The date input's bounds for the day the student leaves. */
export function startBounds(today: string): { min: string; max: string } {
  return { min: today, max: addDays(today, MAX_AHEAD_DAYS) };
}

/** "Sat, 19 Dec": a calendar day as the rest of the app writes days. */
export function dayText(day: string): string {
  return formatDay(`${day}T12:00:00+05:30`);
}

export function nightsText(nights: number): string {
  return nights === 1 ? "1 night" : `${nights} nights`;
}

/** "Sat, 19 Dec to Mon, 21 Dec (2 nights)". */
export function datesText(leave: { start_day: string; end_day: string; nights: number }): string {
  return `${dayText(leave.start_day)} to ${dayText(leave.end_day)} (${nightsText(leave.nights)})`;
}

/** The booking form's start day and nights as the days POST /leave takes, or why not. */
export function bookingDays(
  fields: { start: string; nights: string },
  today: string,
): { start_day: string; end_day: string } | { error: string } {
  const start = dayNumber(fields.start);
  if (start === null) return { error: "Choose the day you leave." };
  const nights = Number(fields.nights);
  if (!/^\d{1,2}$/.test(fields.nights) || nights < 1 || nights > MAX_NIGHTS) {
    return { error: `Choose 1 to ${MAX_NIGHTS} nights.` };
  }
  const first = dayNumber(today) ?? start;
  if (start < first) return { error: "The start day has already passed." };
  if (start > first + MAX_AHEAD_DAYS) {
    return { error: `Book home leave at most ${MAX_AHEAD_DAYS} days ahead.` };
  }
  return { start_day: fields.start, end_day: fromNumber(start + nights) };
}

/**
 * Why the office can't move a leave's end day to `endDay`, or null. `away`: the leave has
 * started, so the new return day can't be in the past (today is fine).
 */
export function endDayError(
  startDay: string,
  endDay: string,
  today: string,
  away: boolean,
): string | null {
  const start = dayNumber(startDay);
  const end = dayNumber(endDay);
  if (start === null || end === null) return "Choose the return day.";
  if (end <= start) return "The return day must be after the start day.";
  if (end - start > MAX_NIGHTS) return `Home leave is at most ${MAX_NIGHTS} nights.`;
  const now = dayNumber(today);
  if (away && now !== null && end < now) return "That day has already passed.";
  return null;
}

/**
 * Whether "I've left for home" is offered: approved, not started, and today is one of its days
 * (from the start day up to the day before the return day).
 */
export function canStartNow(leave: LeaveOut, today: string): boolean {
  return (
    leave.status === "approved" &&
    leave.phase === "booked" &&
    leave.start_day <= today &&
    today < leave.end_day
  );
}

/**
 * The leave Today still shows while the student is out on an ordinary outing: one that is
 * waiting or approved and not started, so they can read it and cancel it. Null otherwise (no
 * leave, it couldn't be loaded, or it is under way and the outing is the leave).
 */
export function leaveWhileOut(list: LeaveList | null | undefined): LeaveOut | null {
  const open = list?.open;
  if (!open) return null;
  if (open.status === "pending") return open;
  return open.status === "approved" && open.phase === "booked" ? open : null;
}

/** A leave's state in a word, for its status chip. */
export function leavePhaseLabel(leave: Pick<LeaveOut, "status" | "phase">): string {
  switch (leave.status) {
    case "pending":
      return "Waiting";
    case "declined":
      return "Declined";
    case "cancelled":
      return "Cancelled";
    case "expired":
      return "Expired";
    default:
      return { booked: "Booked", away: "Away", overdue: "Overdue", back: "Back" }[
        leave.phase ?? "booked"
      ];
  }
}

/**
 * What Today's leave area shows: the open leave ("waiting", or "booked" and not started), the
 * booking form ("book"), or nothing. An open leave shows whether or not bookings are taken; the
 * form only while `booking` (campus.leave_booking). Under way, Today shows the outing instead.
 * `out`: the student is out on an ordinary outing, so never the form.
 */
export function leavePanelView(
  leave: LeaveList,
  booking: boolean,
  out: boolean,
): "waiting" | "booked" | "book" | null {
  if (out && !leaveWhileOut(leave)) return null;
  const open = leave.open;
  if (open?.status === "pending") return "waiting";
  if (open?.status === "approved" && open.phase === "booked") return "booked";
  if (open) return null;
  return booking ? "book" : null;
}

/** The API's refusal of a new booking while leave is switched off (POST /leave, 409). */
export const LEAVE_OFF = "Home leave is switched off right now.";

/**
 * Whether an API refusal means leave is switched off: only a new booking is refused then
 * (409 with LEAVE_OFF); every leave that exists keeps working.
 */
export function leaveSwitchedOff(status: number, detail: string): boolean {
  return status === 409 && detail === LEAVE_OFF;
}

export const LEAVE_VIEWS: readonly { value: LeaveView; label: string }[] = [
  { value: "waiting", label: "Waiting" },
  { value: "booked", label: "Booked" },
  { value: "away", label: "Away" },
  { value: "past", label: "Past" },
];

/** A view of the office's leave answers at most this many (backend home_leave.LISTED). */
export const LEAVE_LISTED = 100;

/**
 * The line over a full Waiting, Booked or Away view: it was cut, and where the rest is. A view
 * of exactly LEAVE_LISTED rows reads the same as a longer one (the API sends no extra row to
 * tell them apart), so the words don't promise that more exist. `narrowable`: the office has
 * more than one hostel and none is chosen, so a hostel shows the rest. Null for a shorter view.
 * (Past pages instead: GET /admin/leave/past.)
 */
export function leaveCutNotice(
  view: Exclude<LeaveView, "past">,
  shown: number,
  narrowable: boolean,
): string | null {
  if (shown < LEAVE_LISTED) return null;
  if (narrowable) return `Showing the first ${LEAVE_LISTED}. Choose a hostel to see the rest.`;
  const when = {
    waiting: "these are decided",
    booked: "these start",
    away: "these students return",
  }[view];
  return `Showing the first ${LEAVE_LISTED}. Any more appear here as ${when}.`;
}

/** The office's Leave view from the address: waiting unless it names exactly one other. */
export function leaveView(param: string | string[] | undefined): LeaveView {
  return LEAVE_VIEWS.find((v) => v.value === param)?.value ?? "waiting";
}

/** Past's Older leave cursor from the address: the API's next_before (a zoned ISO time), else
 * nothing, so a cursor edited by hand starts the page from the newest rather than failing. */
export function leavePastBefore(param: string | string[] | undefined): string | undefined {
  return beforeCursor(param);
}

/** The address for a Leave view, keeping the values given that are set (the hostel; for Past,
 * its dates and the Older leave cursor `before`). */
export function leaveHref(view: LeaveView, keep: Record<string, string | undefined>): string {
  const query = new URLSearchParams();
  if (view !== "waiting") query.set("view", view);
  for (const [key, value] of Object.entries(keep)) if (value) query.set(key, value);
  const search = query.toString();
  return `/admin/leave${search ? `?${search}` : ""}`;
}
