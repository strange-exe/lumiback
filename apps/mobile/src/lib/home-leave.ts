/**
 * Multi-day home leave, as pure functions (no Expo or API imports) so they are unit-tested.
 *
 * Days are IST calendar days (YYYY-MM-DD), whatever the phone's own timezone. The limits here
 * only spare the student a round trip: the server checks every one again, and its answer wins.
 */
import { addDays, dayText, istDay } from "@/lib/corrections";
import { timeLate, timeLeft, type LedReading } from "@/lib/led";
import { SEP } from "@/lib/marks";
import { formatMinutes, formatStamp } from "@/lib/time";
import type { Leave, LeaveBody, LeavePhase, LeaveStatus, OfficeOuting } from "@/lib/types";
import { inViaLabel, outViaLabel } from "@/lib/words";
// A type only (erased): this module still loads without React Native.
import type { ChipTone } from "@/ui/kit";

/** The server's limits (backend services/home_leave.py). */
export const MAX_NIGHTS = 15;
export const MAX_DAYS_AHEAD = 30;
const DESTINATION_MAX = 100;
const REASON_MAX = 200;

export function nightsText(n: number): string {
  return n === 1 ? "1 night" : `${n} nights`;
}

/** The nights a student can choose: 1 to 15. */
export const NIGHT_CHOICES: { value: string; label: string }[] = Array.from(
  { length: MAX_NIGHTS },
  (_, i) => ({ value: String(i + 1), label: nightsText(i + 1) }),
);

function dayLabel(day: string, today: string): string {
  if (day === today) return "Today";
  if (day === addDays(today, 1)) return "Tomorrow";
  return dayText(day);
}

/** The days a leave can start on: today and the next 30, oldest first. */
export function startChoices(now: number = Date.now()): { value: string; label: string }[] {
  const today = istDay(now);
  return Array.from({ length: MAX_DAYS_AHEAD + 1 }, (_, i) => {
    const day = addDays(today, i);
    return { value: day, label: dayLabel(day, today) };
  });
}

export interface LeaveDraft {
  startDay: string;
  nights: number;
  destination: string;
  reason: string;
  parentKnows: boolean;
}

/** What's wrong with the form, in words, or null when it can be sent. */
export function bookingProblem(draft: LeaveDraft, now: number = Date.now()): string | null {
  const today = istDay(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.startDay)) return "Choose a start day.";
  if (draft.startDay < today) return "Choose a start day from today.";
  if (draft.startDay > addDays(today, MAX_DAYS_AHEAD)) {
    return `Home leave can start at most ${MAX_DAYS_AHEAD} days ahead.`;
  }
  if (!Number.isInteger(draft.nights) || draft.nights < 1 || draft.nights > MAX_NIGHTS) {
    return `Choose 1 to ${MAX_NIGHTS} nights.`;
  }
  const destination = draft.destination.trim();
  if (!destination) return "Say where you're going: your home town or city.";
  if (destination.length > DESTINATION_MAX) {
    return `Keep where you're going under ${DESTINATION_MAX} characters.`;
  }
  if (draft.reason.trim().length > REASON_MAX) {
    return `Keep the reason under ${REASON_MAX} characters.`;
  }
  if (!draft.parentKnows) return "Confirm a parent or guardian knows you're going home.";
  return null;
}

/** The POST /leave body (check bookingProblem first). */
export function leaveBody(draft: LeaveDraft): LeaveBody {
  return {
    start_day: draft.startDay,
    end_day: addDays(draft.startDay, draft.nights),
    destination: draft.destination.trim(),
    reason: draft.reason.trim() || null,
    parent_knows: true,
  };
}

/** "Sat 19 Dec to Mon 21 Dec (2 nights)" */
export function datesText(leave: { start_day: string; end_day: string; nights: number }): string {
  return `${dayText(leave.start_day)} to ${dayText(leave.end_day)} (${nightsText(leave.nights)})`;
}

/** A leave that hasn't started can be called off: waiting, or approved and not yet away. */
export function canCancel(leave: Pick<Leave, "status" | "phase">): boolean {
  return leave.status === "pending" || (leave.status === "approved" && leave.phase === "booked");
}

/** "I've left for home": an approved leave not yet started, from its first day until the day
 * before its end day (the server's window). */
export function canStartNow(
  leave: Pick<Leave, "status" | "phase" | "start_day" | "end_day">,
  now: number = Date.now(),
): boolean {
  const today = istDay(now);
  return (
    leave.status === "approved" &&
    leave.phase === "booked" &&
    leave.start_day <= today &&
    today < leave.end_day
  );
}

/** A student's leave in words; the chip's colour only repeats the label. */
export function leaveStatus(
  leave: Leave,
  now: number = Date.now(),
): { label: string; tone: ChipTone; detail: string } {
  const moved =
    leave.original_end_day && leave.original_end_day !== leave.end_day
      ? ` The hostel office moved your return to ${dayText(leave.end_day)}.`
      : "";
  switch (leave.status) {
    case "pending":
      return {
        label: "Waiting for approval",
        tone: "accent",
        detail: "Your hostel's warden decides. You'll get a notification.",
      };
    case "declined":
      return {
        label: "Declined",
        tone: "danger",
        detail: leave.note ?? "Contact the hostel office for details.",
      };
    case "cancelled":
      return { label: "Cancelled", tone: "muted", detail: "You called this leave off." };
    case "expired":
      return {
        label: "Expired",
        tone: "muted",
        detail: "It wasn't approved in time. Book again if you still need to go.",
      };
    case "approved":
      break;
  }
  switch (leave.phase) {
    case "away":
      return {
        label: "On home leave",
        tone: "out",
        detail: `Scan in at the gate when you're back.${moved}`,
      };
    case "overdue":
      return {
        label: "Overdue",
        tone: "danger",
        detail: `You're past your return time. Scan in at the gate, or call the hostel office.${moved}`,
      };
    case "back":
      return { label: "Back", tone: "muted", detail: "Your leave is closed." };
    default:
      return {
        label: "Approved",
        tone: "good",
        detail: canStartNow(leave, now)
          ? `Scan out at the gate when you leave, or tap I've left for home.${moved}`
          : `Starts ${dayText(leave.start_day)}. Scan out at the gate when you leave.${moved}`,
      };
  }
}

/** The Leave card shows while bookings are open, or for a leave the student already has (one
 * still open when an admin switched leave off, which keeps its whole life). */
export function showLeaveCard(booking: boolean | undefined, open: Leave | null): boolean {
  return booking === true || open !== null;
}

/** The days the office can move an approved leave's end day to: after its start, up to 15
 * nights, and once the student is away, not before today. */
export function endDayChoices(
  leave: { start_day: string; phase: LeavePhase | null },
  now: number = Date.now(),
): { value: string; label: string }[] {
  const today = istDay(now);
  const away = leave.phase === "away" || leave.phase === "overdue";
  let first = addDays(leave.start_day, 1);
  if (away && first < today) first = today;
  const last = addDays(leave.start_day, MAX_NIGHTS);
  const choices: { value: string; label: string }[] = [];
  for (let day = first; day <= last; day = addDays(day, 1)) {
    choices.push({ value: day, label: dayLabel(day, today) });
  }
  return choices;
}

/** A trip's title in lists (History, Recent trips): a home leave says so. */
export function tripTitle(outing: { destination: string | null; home_leave?: unknown }): string {
  if (outing.home_leave) {
    return outing.destination ? `Home leave: ${outing.destination}` : "Home leave";
  }
  return outing.destination ?? "Outing";
}

const DAY_MINUTES = 1440;

/** The Out board on home leave: whole days while a day or more is left (or late), then the
 * usual hours and minutes. `minutesLeft` is negative once overdue. */
export function leaveReading(minutesLeft: number): LedReading {
  const late = minutesLeft < 0;
  const span = Math.abs(Math.round(minutesLeft));
  if (span < DAY_MINUTES) return late ? timeLate(span) : timeLeft(span);
  const days = Math.floor(span / DAY_MINUTES);
  const word = `${days === 1 ? "day" : "days"} ${late ? "late" : "left"}`;
  return {
    text: late ? `+${days}` : String(days),
    state: late ? "late" : "out",
    unit: word,
    label: `${days} ${word}`,
  };
}

const OFFICE_STATUS: Record<Exclude<LeaveStatus, "approved">, { label: string; tone: ChipTone }> = {
  pending: { label: "Waiting", tone: "accent" },
  declined: { label: "Declined", tone: "danger" },
  cancelled: { label: "Cancelled by the student", tone: "muted" },
  expired: { label: "Expired", tone: "muted" },
};

const OFFICE_PHASE: Record<LeavePhase, { label: string; tone: ChipTone }> = {
  booked: { label: "Booked", tone: "good" },
  away: { label: "Away", tone: "out" },
  overdue: { label: "Overdue", tone: "danger" },
  back: { label: "Back", tone: "muted" },
};

/** A started leave's outing on the office's Leave card: when and how they left (from out_via
 * alone), when and, if the office or nobody recorded it, how they came back (null while away),
 * and how late (so far while out, final once back; null when not). */
export function officeLeaveLines(outing: OfficeOuting): {
  left: string;
  back: string | null;
  late: string | null;
} {
  const backVia = inViaLabel(outing.in_via);
  return {
    left: `Left ${formatStamp(outing.left_at)}${SEP}${outViaLabel(outing.out_via, outing.out_gate)}`,
    back: outing.returned_at
      ? `Back ${formatStamp(outing.returned_at)}${backVia ? `${SEP}${backVia}` : ""}`
      : null,
    late: outing.late_minutes > 0 ? `${formatMinutes(outing.late_minutes)} late` : null,
  };
}

/** A leave's chip in the office: the phase of an approved one, else its status. */
export function officeLeaveChip(leave: { status: LeaveStatus; phase: LeavePhase | null }): {
  label: string;
  tone: ChipTone;
} {
  if (leave.status !== "approved") return OFFICE_STATUS[leave.status];
  return OFFICE_PHASE[leave.phase ?? "booked"];
}
