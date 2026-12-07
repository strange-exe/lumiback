/**
 * The office's long lists (2026-12-07): saying when a list was cut, paging both ways, and
 * one-click date ranges. Pure, so `node --test` can load it.
 */

import { isUuid } from "../../lib/ids.ts";

// ---------- the register: say when a list stopped short ----------

/** The register's lists answer at most this many rows (backend services/admin.REGISTER_MAX). */
export const REGISTER_MAX = 500;

/**
 * An answer asked for with `limit` = max + 1: the rows to show, and whether more were left out
 * (the extra row only says so; it is never shown).
 */
export function cutList<T>(
  answer: readonly T[],
  max: number = REGISTER_MAX,
): {
  rows: T[];
  cut: boolean;
} {
  return { rows: answer.slice(0, max), cut: answer.length > max };
}

/** The line under a register list's heading: how many are shown, and what to do when cut. */
export function listCount(shown: number, cut: boolean): string {
  if (cut) return `Showing the first ${shown}. Narrow by hostel or search to see the rest.`;
  return `${shown} ${shown === 1 ? "student" : "students"}.`;
}

// ---------- People: where this page is, and the way back ----------

/** Earlier pages' cursors kept in the address for Previous; older ones are dropped. */
export const MAX_TRAIL = 40;

/**
 * The `trail` parameter: the `after` cursors of the pages before this one (page 2 onward),
 * oldest first, comma separated. Anything that isn't an id is dropped; at most MAX_TRAIL.
 */
export function parseTrail(value: unknown): string[] {
  // A bound before splitting: a few more ids than are kept, never an arbitrarily long string.
  if (typeof value !== "string" || value.length > 2 * MAX_TRAIL * 37) return [];
  return value
    .split(",")
    .filter((id) => isUuid(id))
    .map((id) => id.toLowerCase())
    .slice(-MAX_TRAIL);
}

/** The page number: 1 without a cursor, else 2 + how many cursored pages came before. */
export function pageNumber(after: string | undefined, trail: readonly string[]): number {
  return after ? trail.length + 2 : 1;
}

/** The next page's trail: this page's cursor joins it (the first page has none). */
export function nextTrail(trail: readonly string[], after: string | undefined): string[] {
  return (after ? [...trail, after] : [...trail]).slice(-MAX_TRAIL);
}

/**
 * The page before this one: its cursor (none: the first page) and its trail. Null on the first
 * page, where there is nothing before.
 */
export function previousPage(
  after: string | undefined,
  trail: readonly string[],
): { after: string | undefined; trail: string[] } | null {
  if (!after) return null;
  if (trail.length === 0) return { after: undefined, trail: [] };
  return { after: trail.at(-1), trail: trail.slice(0, -1) };
}

/** "Showing 51-100 of 412"; without a total (or one the page has outrun), the range alone. */
export function peopleRange(
  page: number,
  shown: number,
  total: number | null,
  size: number,
): string {
  if (shown === 0) return "No one shown.";
  const first = (page - 1) * size + 1;
  const last = first + shown - 1;
  const of = total !== null && total >= last ? ` of ${total}` : "";
  return first === last ? `Showing ${first}${of}.` : `Showing ${first}-${last}${of}.`;
}

// ---------- escalations: older pages ----------

const AWARE_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

/** A `before` cursor from the address: an ISO time with its zone, else nothing. */
export function beforeCursor(value: unknown): string | undefined {
  if (typeof value !== "string" || !AWARE_ISO.test(value)) return undefined;
  return Number.isNaN(Date.parse(value)) ? undefined : value;
}

/**
 * One page from an answer asked for with `limit` = size + 1, newest first: the rows to show,
 * and the cursor for the older page (the last shown row's time), or null when none follows.
 */
export function olderPage<T extends { created_at: string }>(
  answer: readonly T[],
  size: number,
): { rows: T[]; older: string | null } {
  const rows = answer.slice(0, size);
  const last = rows.at(-1);
  return { rows, older: answer.length > size && last ? last.created_at : null };
}

// ---------- printing ----------

const STAMP_DAY = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  day: "numeric",
  month: "short",
  year: "numeric",
});
const STAMP_TIME = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Kolkata",
  hour: "numeric",
  minute: "2-digit",
});

/** The line a printout carries: "Printed 8 Dec 2026, 1:35 AM IST by Office Admin". */
export function printStamp(name: string, at: Date): string {
  return `Printed ${STAMP_DAY.format(at)}, ${STAMP_TIME.format(at)} IST by ${name}`;
}

// ---------- date ranges: one click for the common ones ----------

export interface DateRange {
  label: string;
  from: string;
  to: string;
}

function parts(day: string): [number, number, number] {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return [y, m, d];
}

function iso(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** `day` (YYYY-MM-DD) moved by `days`, on the calendar (no clock, no time zone). */
export function addDays(day: string, days: number): string {
  const [y, m, d] = parts(day);
  const moved = new Date(Date.UTC(y, m - 1, d + days));
  return iso(moved.getUTCFullYear(), moved.getUTCMonth() + 1, moved.getUTCDate());
}

/**
 * The quick ranges for `today` (an IST date): Today, Last 7 days (today included), This month
 * (to today) and Last month (all of it).
 */
export function dateRanges(today: string): DateRange[] {
  const [y, m] = parts(today);
  const lastMonthEnd = addDays(iso(y, m, 1), -1);
  const [ly, lm] = parts(lastMonthEnd);
  return [
    { label: "Today", from: today, to: today },
    { label: "Last 7 days", from: addDays(today, -6), to: today },
    { label: "This month", from: iso(y, m, 1), to: today },
    { label: "Last month", from: iso(ly, lm, 1), to: lastMonthEnd },
  ];
}

/** The page's address with this range: its other parameters kept, any page cursor dropped. */
export function rangeHref(
  path: string,
  params: Readonly<Record<string, string | undefined>>,
  range: { from: string; to: string },
): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value && key !== "from" && key !== "to" && key !== "before") query.set(key, value);
  }
  query.set("from", range.from);
  query.set("to", range.to);
  return `${path}?${query.toString()}`;
}
