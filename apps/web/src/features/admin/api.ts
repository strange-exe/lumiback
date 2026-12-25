import "server-only";

import { cache } from "react";

import { REGISTER_MAX } from "@/features/admin/lists";
import { callBackend, streamBackend } from "@/lib/backend";
import type {
  AdminLeave,
  AdminOuting,
  AdminOverview,
  AdminScanPage,
  AdminRequest,
  AdminUser,
  AuditPage,
  CampusSettings,
  CorrectionQueue,
  ErrorGroupList,
  Escalation,
  Gate,
  HelpRequest,
  Holiday,
  Hostel,
  LeavePage,
  LeaveView,
  OfficeStudent,
  RecordLeavePage,
  RecordOutingPage,
  RecordRequestPage,
  Report,
  Role,
  RuleSet,
  ScanResult,
  StudentRecord,
} from "@/lib/types";

interface RegisterFilters {
  hostel?: string;
  q?: string;
}

/**
 * One more than the register shows (REGISTER_MAX), so the page can tell the list was cut and
 * say so (features/admin/lists.ts cutList).
 */
function registerQuery(filters: RegisterFilters): URLSearchParams {
  const query = new URLSearchParams({ limit: String(REGISTER_MAX + 1) });
  if (filters.hostel) query.set("hostel_id", filters.hostel);
  if (filters.q) query.set("q", filters.q);
  return query;
}

/** A page of a list, and the list's total across every page (null: the API didn't say). */
export interface Counted<T> {
  rows: T[];
  total: number | null;
}

/** A list asked for with ?count=true: its rows, and the total from X-Total-Count. */
async function callCounted<T>(path: string, token: string): Promise<Counted<T>> {
  const response = await streamBackend(path, { token });
  const header = response.headers.get("x-total-count");
  const total = header !== null && /^\d{1,9}$/.test(header) ? Number(header) : null;
  return { rows: (await response.json()) as T[], total };
}

/** The ids reaching here were checked as UUIDs by the page; encoding is belt and braces. */
function recordPath(
  id: string,
  list: "outings" | "requests" | "leave" | "scans",
  before?: string,
): string {
  const path = `/admin/students/${encodeURIComponent(id)}/${list}`;
  return before ? `${path}?${new URLSearchParams({ before }).toString()}` : path;
}

/** Reads for admin Server Components. The backend enforces the admin role on every call. */
export const adminApi = {
  /** Read by the office layout (tab counts) and the Register in the same render: one call. */
  overview: cache((token: string): Promise<AdminOverview> =>
    callBackend<AdminOverview>("/admin/overview", { token }),
  ),

  /** `hostel`: one of the office's hostels (else a 404). `q`: a name or roll number. */
  outings(
    token: string,
    state: "all" | "out" | "overdue" = "all",
    filters: RegisterFilters = {},
  ): Promise<AdminOuting[]> {
    const query = registerQuery(filters);
    query.set("state", state);
    return callBackend<AdminOuting[]>(`/admin/outings?${query.toString()}`, { token });
  },

  lateToday(token: string, filters: RegisterFilters = {}): Promise<AdminOuting[]> {
    const search = registerQuery(filters).toString();
    return callBackend<AdminOuting[]>(`/admin/late-today?${search}`, { token });
  },

  /** `q`: a student's name or roll number. `from`/`to`: IST days (YYYY-MM-DD), inclusive. */
  scans(
    token: string,
    filters: {
      before?: string;
      gate?: string;
      /** One of the office's hostels (else a 404): its students' scans only. */
      hostel?: string;
      result?: ScanResult;
      q?: string;
      from?: string;
      to?: string;
    },
  ): Promise<AdminScanPage> {
    const query = new URLSearchParams({ limit: "50" });
    if (filters.before) query.set("before", filters.before);
    if (filters.gate) query.set("gate_id", filters.gate);
    if (filters.hostel) query.set("hostel_id", filters.hostel);
    if (filters.result) query.set("result", filters.result);
    if (filters.q) query.set("q", filters.q);
    if (filters.from) query.set("from", filters.from);
    if (filters.to) query.set("to", filters.to);
    return callBackend<AdminScanPage>(`/admin/scans?${query.toString()}`, { token });
  },

  /** The admin audit log, newest first (admins and developers only). */
  audit(
    token: string,
    filters: { before?: string; area?: string; q?: string; from?: string; to?: string },
  ): Promise<AuditPage> {
    const query = new URLSearchParams({ limit: "50" });
    for (const key of ["before", "area", "q", "from", "to"] as const) {
      const value = filters[key];
      if (value) query.set(key, value);
    }
    return callBackend<AuditPage>(`/admin/audit?${query.toString()}`, { token });
  },

  /** One student's record: a 404 for anyone who isn't a student this office looks after. */
  studentRecord(token: string, id: string): Promise<StudentRecord> {
    return callBackend<StudentRecord>(`/admin/students/${encodeURIComponent(id)}`, { token });
  },
  recordOutings(token: string, id: string, before?: string): Promise<RecordOutingPage> {
    return callBackend<RecordOutingPage>(recordPath(id, "outings", before), { token });
  },
  recordRequests(token: string, id: string, before?: string): Promise<RecordRequestPage> {
    return callBackend<RecordRequestPage>(recordPath(id, "requests", before), { token });
  },
  recordScans(token: string, id: string, before?: string): Promise<AdminScanPage> {
    return callBackend<AdminScanPage>(recordPath(id, "scans", before), { token });
  },
  /** Their home leaves booked from this office's hostels (readable with leave switched off). */
  recordLeave(token: string, id: string, before?: string): Promise<RecordLeavePage> {
    return callBackend<RecordLeavePage>(recordPath(id, "leave", before), { token });
  },

  /**
   * One view of the office's home leave (readable with leave switched off). `hostel`: one of
   * the office's hostels (else a 404).
   */
  leave(token: string, view: LeaveView, filters: { hostel?: string } = {}): Promise<AdminLeave[]> {
    const query = new URLSearchParams({ view });
    if (filters.hostel) query.set("hostel_id", filters.hostel);
    return callBackend<AdminLeave[]>(`/admin/leave?${query.toString()}`, { token });
  },

  /**
   * The leave register: closed leaves, newest closed first, a page at a time. `from`/`to`: IST
   * days on the leave's start day. `before`: the last page's next_before.
   */
  leavePast(
    token: string,
    filters: { hostel?: string; from?: string; to?: string; before?: string } = {},
  ): Promise<LeavePage> {
    const query = new URLSearchParams();
    if (filters.hostel) query.set("hostel_id", filters.hostel);
    if (filters.from) query.set("from", filters.from);
    if (filters.to) query.set("to", filters.to);
    if (filters.before) query.set("before", filters.before);
    const search = query.toString();
    return callBackend<LeavePage>(`/admin/leave/past${search ? `?${search}` : ""}`, { token });
  },

  gates(token: string): Promise<Gate[]> {
    return callBackend<Gate[]>("/admin/gates", { token });
  },

  settings(token: string): Promise<CampusSettings> {
    return callBackend<CampusSettings>("/admin/settings", { token });
  },

  /**
   * Admins' people search: `q` (2+ letters) and/or one role, with phone numbers. With a role,
   * by name; a search alone, staff first. `limit` at a time (without it, 50 by role and 20 for
   * a search); `after`: the last id of the page before.
   */
  users(
    token: string,
    filters: { q?: string; role?: Role; after?: string; limit?: number },
  ): Promise<Counted<AdminUser>> {
    const query = new URLSearchParams({ count: "true" });
    if (filters.q) query.set("q", filters.q);
    if (filters.role) query.set("role", filters.role);
    if (filters.after) query.set("after", filters.after);
    if (filters.limit) query.set("limit", String(filters.limit));
    return callCounted<AdminUser>(`/admin/users?${query.toString()}`, token);
  },

  /**
   * People the office looks after, with their phone numbers: a warden's own hostels' students,
   * or (for an admin) anyone matching `q`. `account`: only those who haven't set up, or only
   * accounts turned off (for an admin, staff too). `hostel`: one hostel's people only. `role`:
   * one role's people (admins only; the API ignores it for anyone else). By name, `limit` at a
   * time (300 without it); `after`: the last id of the page before.
   */
  students(
    token: string,
    filters: {
      q?: string;
      account?: "invited" | "off";
      hostel?: string;
      role?: Role;
      after?: string;
      limit?: number;
    },
  ): Promise<Counted<OfficeStudent>> {
    const query = new URLSearchParams({ count: "true" });
    if (filters.hostel) query.set("hostel_id", filters.hostel);
    if (filters.q) query.set("q", filters.q);
    if (filters.account) query.set("account", filters.account);
    if (filters.role) query.set("role", filters.role);
    if (filters.after) query.set("after", filters.after);
    if (filters.limit) query.set("limit", String(filters.limit));
    return callCounted<OfficeStudent>(`/admin/students?${query.toString()}`, token);
  },

  /** A day's requests: today, or an earlier day (YYYY-MM-DD, already checked by the page). */
  requests(token: string, day?: string | null): Promise<AdminRequest[]> {
    const query = day ? `?${new URLSearchParams({ day }).toString()}` : "";
    return callBackend<AdminRequest[]>(`/admin/requests${query}`, { token });
  },

  /**
   * Newest first. `limit`: how many (the API's 100 when not given; a page asks one more than it
   * shows). `before`/`before_id`: the created_at and id of the last one on the page before.
   * `from`/`to`: IST days. `hostel`: one of the office's hostels (else a 404). Every value was
   * checked by the page.
   */
  escalations(
    token: string,
    state: "open" | "all" = "open",
    filters: {
      before?: string;
      before_id?: string;
      from?: string;
      to?: string;
      hostel?: string;
      limit?: number;
    } = {},
  ): Promise<Escalation[]> {
    const query = new URLSearchParams({ state });
    if (filters.before) query.set("before", filters.before);
    if (filters.before && filters.before_id) query.set("before_id", filters.before_id);
    if (filters.from) query.set("from", filters.from);
    if (filters.to) query.set("to", filters.to);
    if (filters.hostel) query.set("hostel_id", filters.hostel);
    if (filters.limit) query.set("limit", String(filters.limit));
    return callBackend<Escalation[]>(`/admin/escalations?${query.toString()}`, { token });
  },

  /** Students who pressed Help while out, newest first, in this office's hostels. */
  help(token: string, state: "open" | "all" = "open"): Promise<HelpRequest[]> {
    return callBackend<HelpRequest[]>(`/admin/help?state=${state}`, { token });
  },

  /** Students' correction asks, and returns the gate never saw, in this office's hostels. */
  corrections(token: string): Promise<CorrectionQueue> {
    return callBackend<CorrectionQueue>("/admin/corrections", { token });
  },

  ruleSets(token: string): Promise<RuleSet[]> {
    return callBackend<RuleSet[]>("/admin/rule-sets", { token });
  },

  /** The hostels this person looks after (a warden's own; every hostel for an admin). */
  myHostels(token: string): Promise<Hostel[]> {
    return callBackend<Hostel[]>("/admin/my-hostels", { token });
  },
  hostels(token: string): Promise<Hostel[]> {
    return callBackend<Hostel[]>("/admin/hostels", { token });
  },

  holidays(token: string, year: number): Promise<Holiday[]> {
    return callBackend<Holiday[]>(`/admin/holidays?year=${year}`, { token });
  },

  /** Counts per hostel the office looks after, for IST days `from` to `to` (checked dates). */
  report(token: string, from: string, to: string): Promise<Report> {
    const query = new URLSearchParams({ from, to });
    return callBackend<Report>(`/admin/reports?${query.toString()}`, { token });
  },

  /** The latest groups of errors from the website and the app: developers only. */
  errors(token: string): Promise<ErrorGroupList> {
    return callBackend<ErrorGroupList>("/errors?limit=50", { token });
  },
};
