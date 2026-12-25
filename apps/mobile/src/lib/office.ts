/** Hostel office helpers with no app dependencies (unit-tested). API calls: office-api.ts. */
import { formatTime } from "@/lib/time";
import type {
  AccountFilter,
  AccountState,
  DayRule,
  OfficeScan,
  Role,
  ScanResult,
} from "@/lib/types";

/** What each scan result means, in the website's words. */
export const SCAN_RESULT_LABEL: Record<ScanResult, string> = {
  accepted: "Accepted",
  bad_code: "Invalid or old code",
  gate_off: "Gate switched off",
  too_far: "Too far from the gate",
  weak_gps: "GPS too weak",
  mock_gps: "Mock location",
  not_allowed: "Outside the outing rules",
};

const SCANS_PER_PAGE = 30;

/** A search the API takes (2+ letters, trimmed), or null. */
function searchTerm(q: string | null | undefined): string | null {
  const term = q?.trim() ?? "";
  return term.length >= 2 ? term : null;
}

/** The query for one page of the scan log; filters left unset are left out. */
export function scanQuery(filter: {
  before?: number | null;
  gateId?: string | null;
  result?: ScanResult | null;
  /** One of the office's hostels: its students' scans only. */
  hostelId?: string | null;
  /** A student's name or roll number (2+ letters). */
  q?: string | null;
}): string {
  const query = new URLSearchParams({ limit: String(SCANS_PER_PAGE) });
  if (filter.before != null) query.set("before", String(filter.before));
  if (filter.gateId) query.set("gate_id", filter.gateId);
  if (filter.result) query.set("result", filter.result);
  if (filter.hostelId) query.set("hostel_id", filter.hostelId);
  const q = searchTerm(filter.q);
  if (q) query.set("q", q);
  return query.toString();
}

/** GET /admin/leave/past's query: 20 a page, then the page closed before `before`. */
export function leavePastQuery(before: string | null): string {
  const query = new URLSearchParams({ limit: "20" });
  if (before) query.set("before", before);
  return query.toString();
}

/** The office's outings list ("" or "?..."): a state ("back" for back today) and a search. */
export function outingsQuery(filter: { state?: "back" | null; q?: string | null }): string {
  const query = new URLSearchParams();
  if (filter.state) query.set("state", filter.state);
  const q = searchTerm(filter.q);
  if (q) query.set("q", q);
  const qs = query.toString();
  return qs ? `?${qs}` : "";
}

/** The students list's query string ("" or "?..."); searches under 2 letters are left out, as
 * the API ignores them. `role`: one role's people (admins only; ignored for anyone else). */
export function studentsQuery(filter: {
  hostelId?: string | null;
  q?: string;
  account?: AccountFilter | null;
  role?: Role | null;
  /** The last person of the page before (the API's cursor). */
  after?: string | null;
  /** How many to send, 1-300 (the API's default without it is 300). */
  limit?: number | null;
}): string {
  const query = new URLSearchParams();
  if (filter.hostelId) query.set("hostel_id", filter.hostelId);
  const q = searchTerm(filter.q);
  if (q) query.set("q", q);
  if (filter.account) query.set("account", filter.account);
  if (filter.role) query.set("role", filter.role);
  if (filter.after) query.set("after", filter.after);
  if (filter.limit) query.set("limit", String(filter.limit));
  const qs = query.toString();
  return qs ? `?${qs}` : "";
}

/** People the Students list adds at a time. */
export const STUDENTS_PAGE = 50;
/** The most the API sends in one answer (backend services/admin.py STUDENTS_MAX). */
const API_MAX = 300;

/**
 * The first `wanted` people of a list the API pages by cursor, and whether more follow. Each
 * request asks for one more than it keeps, to know if there is a next page, and stays within
 * the API's 300.
 */
export async function peopleUpTo<P extends { id: string }>(
  page: (after: string | null, limit: number) => Promise<P[]>,
  wanted: number,
): Promise<{ people: P[]; more: boolean }> {
  const people: P[] = [];
  let after: string | null = null;
  while (people.length < wanted) {
    const keep = Math.min(wanted - people.length, API_MAX - 1);
    const got = await page(after, keep + 1);
    people.push(...got.slice(0, keep));
    if (got.length <= keep) return { people, more: false };
    const last = people[people.length - 1]!.id as unknown;
    // Paging on from no id would start the list again and show people twice.
    if (typeof last !== "string" || last === "")
      throw new Error("A person came back without an id");
    after = last;
  }
  return { people, more: true };
}

/** A loaded list, only if it is the one now asked for (`key`); otherwise none yet. */
export function listFor<L extends { key: string }>(
  loaded: L | undefined,
  key: string,
): L | undefined {
  return loaded?.key === key ? loaded : undefined;
}

/** The search a list applies as its box is typed in (`applied` is the one in use): none once
 * the box is cleared, so no search stays applied that no one can see; otherwise the applied
 * one stays until the keyboard's search key. */
export function searchAfterTyping(text: string, applied: string): string {
  return text.trim() === "" ? "" : applied;
}

/** The Students screen's role chips (admins and developers only; owner D1, 2026-11-09). */
export const ROLE_CHIPS: readonly { value: "all" | Role; label: string }[] = [
  { value: "all", label: "All" },
  { value: "student", label: "Students" },
  { value: "warden", label: "Wardens" },
  { value: "head_warden", label: "Head wardens" },
  { value: "admin", label: "Admins" },
  { value: "developer", label: "Developers" },
];

/** The line above a list: how many are shown, and whether more follow. */
export function shownLine(shown: number, more: boolean): string {
  if (shown === 0) return "No one shown.";
  const count = `${shown} ${shown === 1 ? "person" : "people"}`;
  return more ? `The first ${count} shown. Show more at the end, or search.` : `${count} shown.`;
}

/** "12 m from the gate (GPS ±9 m)"; null when the scan had no position (a bad code). */
export function scanDistance(scan: Pick<OfficeScan, "distance_m" | "accuracy_m">): string | null {
  if (scan.distance_m === null) return null;
  const accuracy = scan.accuracy_m === null ? "" : ` (GPS ±${Math.round(scan.accuracy_m)} m)`;
  return `${Math.round(scan.distance_m)} m from the gate${accuracy}`;
}

/** Today's date on the campus clock (IST, UTC+5:30, no daylight saving), as YYYY-MM-DD. */
export function campusToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** A typed holiday date: "25/12/2026" (day first, as written in India) or "2026-12-25".
 * `today` is campusToday(); a holiday can't be added for a day that has passed. */
export function parseHolidayDate(
  input: string,
  today: string,
): { day: string } | { error: string } {
  const text = input.trim();
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const parts = dmy ? [dmy[3], dmy[2], dmy[1]] : iso ? [iso[1], iso[2], iso[3]] : null;
  if (!parts) return { error: "Type the date as day/month/year, for example 25/12/2026." };
  const [y, m, d] = parts.map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (
    y < 2020 ||
    y > 2100 ||
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d
  ) {
    return { error: "That date doesn't exist. Check the day and month." };
  }
  const day = date.toISOString().slice(0, 10);
  if (day < today) return { error: "That date has passed. Pick today or a later date." };
  return { day };
}

export const DAY_LABEL: Record<DayRule["day_type"], string> = {
  weekday: "Weekdays",
  saturday: "Saturday",
  sunday: "Sunday",
  holiday: "Holidays",
};

/** "18:00" -> "6:00 PM" (campus clock values, no time zone involved). */
export function clock(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  if (h === undefined || m === undefined || Number.isNaN(h) || Number.isNaN(m)) return hhmm;
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** One day's rules in words, as the website's rules form says them. */
export function dayLine(d: DayRule): string {
  const parts = [`${clock(d.opens_at)}–${clock(d.return_by)}`];
  if (d.needs_form) {
    parts.push("needs approval");
    if (d.max_minutes) parts.push(`up to ${Math.round((d.max_minutes / 60) * 10) / 10} h`);
    if (d.no_form_from) parts.push(`no form needed from ${clock(d.no_form_from)}`);
  } else {
    parts.push("no form needed");
  }
  return parts.join(" · ");
}

/** The address a gate's tablet opens. The token stays in the #fragment (never sent to a server). */
export function kioskLink(webUrl: string, token: string): string {
  return `${webUrl}/kiosk#k=${token}`;
}

/** How to use a pairing code (typed on the gate's tablet instead of sending it a link). */
export function pairingSteps(webUrl: string, gate: string, expiresAt: string): string {
  return (
    `On the tablet at ${gate}, open ${webUrl}/kiosk and enter this code. ` +
    `It works once, until ${formatTime(expiresAt)}. Pairing replaces the gate's kiosk link, so ` +
    `a tablet using the old one stops showing codes.`
  );
}

/** Admin powers: admins, and developers (who have every admin power). */
export function isAdmin(role: Role | undefined): boolean {
  return role === "admin" || role === "developer";
}

export function isStaff(role: Role | undefined): boolean {
  return role === "warden" || role === "head_warden" || isAdmin(role);
}

/** Only a developer may view the app as another role. */
export function isDeveloper(role: Role | undefined): boolean {
  return role === "developer";
}

/** Admins and head wardens look after every hostel; a warden, only theirs. */
export function everyHostel(role: Role | undefined): boolean {
  return role === "head_warden" || isAdmin(role);
}

/** Who may change the outing rules (on the website) and the holidays (here too): admins and
 * head wardens. */
export function canEditRules(role: Role | undefined): boolean {
  return everyHostel(role);
}

/** Who may post to the hostel board: wardens (their own hostels), and head wardens, admins and
 * developers (any hostels, or all). A developer has everything any role has (owner,
 * 2026-11-27). Gates every way in to posting. */
export function canPostToBoard(role: Role | undefined): boolean {
  return role === "warden" || everyHostel(role);
}

export const ROLE_LABEL: Record<Role, string> = {
  student: "Student",
  warden: "Warden",
  head_warden: "Head warden",
  admin: "Admin",
  developer: "Developer",
};

/** A person's account in words, or null when it's in use (nothing to say). */
export function accountLabel(account: AccountState): string | null {
  switch (account) {
    case "invited":
      return "Hasn't set up";
    case "reset":
      return "Password reset sent";
    case "off":
      return "Turned off";
    default:
      return null;
  }
}

/**
 * The "Send password link" confirmation, by what the server will do (see
 * POST /admin/users/{id}/password-link): an invited student gets their set-up link again; any
 * other gets a reset link, which for an active account stops their password working now.
 */
export function passwordLinkCopy(account: AccountState): { title: string; message: string } {
  if (account === "invited") {
    return {
      title: "Send the set-up link again?",
      message: "Sends their set-up link again (valid 7 days).",
    };
  }
  if (account === "reset") {
    return {
      title: "Send a new password link?",
      message:
        "Sends them a new link to choose a password (valid 24 hours). The link sent before stops working.",
    };
  }
  return {
    title: "Reset their password?",
    message:
      "Their current password stops working now and they're signed out everywhere. They get an email to choose a new one (valid 24 hours).",
  };
}

/** "+919876543210" -> "+91 98765 43210"; anything else is shown as stored. */
export function formatPhone(phone: string): string {
  const india = /^\+91(\d{5})(\d{5})$/.exec(phone);
  return india ? `+91 ${india[1]} ${india[2]}` : phone;
}
