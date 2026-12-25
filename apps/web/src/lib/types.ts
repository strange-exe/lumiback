/** Shapes returned by the FastAPI backend (see backend/app/schemas.py). */

export interface User {
  id: string;
  name: string;
  email: string;
  roll_no: string | null;
  hostel: string | null;
  email_verified: boolean;
  created_at: string;
  role: Role;
  /**
   * GET /auth/me while a developer views as a role (read-only): that role, which `role` then
   * equals too (the real role is "developer"). Null or missing otherwise.
   */
  viewing_as?: ViewRole | null;
}

/** A warden is the hostel office for the hostels an admin assigned; a head warden, for every
 * hostel, and also sets the outing rules; an admin, for everything. A developer is an admin
 * who can also view the site as another role, read-only (granted only by a server script). */
export type Role = "student" | "warden" | "head_warden" | "admin" | "developer";

export const ROLE_LABEL: Record<Role, string> = {
  student: "Student",
  warden: "Warden",
  head_warden: "Head warden",
  admin: "Admin",
  developer: "Developer",
};

/** Every admin power: admins and developers. */
export function isAdminRole(role: Role): boolean {
  return role === "admin" || role === "developer";
}

/** A role a developer can view the site as (read-only, with their own data). */
export type ViewRole = Exclude<Role, "developer">;

export interface TokenPair {
  access_token: string;
  token_type: "bearer";
  expires_in: number;
  refresh_token: string;
}

/** One place the account is signed in (GET /auth/devices), most recently active first. */
export interface Device {
  id: string;
  /** "Chrome on Windows", "Lumiback app on Android 14"; null when it wasn't recognised. */
  device: string | null;
  signed_in_at: string;
  last_active_at: string;
  /** The device asking. False on every row when this one signed in before devices existed. */
  current: boolean;
}

export type OutingStatus = "out" | "overdue" | "returned";

export interface Outing {
  id: string;
  destination: string | null;
  purpose: string | null;
  /** ISO timestamps with +05:30 offset (IST). */
  left_at: string;
  expected_return_at: string;
  returned_at: string | null;
  status: OutingStatus;
  late_minutes: number;
  duration_minutes: number | null;
  /** "gate": scanned at a gate with a GPS check; "self": the student logged it. */
  out_via: "self" | "gate";
  in_via: InVia | null;
  /** The answer to "you're late, are you OK?". */
  late_reply?: LateReply | null;
  /** Safe return: the share the emergency contact follows until the student is back. */
  safe_return_session_id?: string | null;
  /** The latest correction of this outing (asked by the student or made by the office). */
  correction?: Correction | null;
  /** Only on the current outing: the hostel office to call while out or late. */
  office?: OfficeContact | null;
  /** "Running late?": the due time before the student moved it (expected_return_at is the new one). */
  original_return_at?: string | null;
  running_late_minutes?: number | null;
  running_late_reason?: string | null;
  running_late_at?: string | null;
  /** What can be chosen now (a subset of 15, 30, 60); [] means the control isn't shown. */
  running_late_choices?: number[];
  /** This outing is the student's home leave: due back on its end day. */
  home_leave?: LeaveBrief | null;
}

// ---------- home leave (backend/app/api/home_leave.py) ----------

export type LeaveStatus = "pending" | "approved" | "declined" | "cancelled" | "expired";
/** Derived by the server: approved and not started, away (not yet due), overdue, or back. */
export type LeavePhase = "booked" | "away" | "overdue" | "back";

/** The home leave an outing is (on the outing, the register and a gate scan's answer). */
export interface LeaveBrief {
  id: string;
  /** IST calendar days, YYYY-MM-DD. */
  start_day: string;
  end_day: string;
}

/** A student's own home leave (GET /leave). */
export interface LeaveOut {
  id: string;
  /** IST calendar days, YYYY-MM-DD; nights = end_day - start_day. */
  start_day: string;
  end_day: string;
  nights: number;
  destination: string;
  reason: string | null;
  status: LeaveStatus;
  /** Null unless approved. */
  phase?: LeavePhase | null;
  /** The office's note, e.g. why it was declined. */
  note: string | null;
  decided_at: string | null;
  created_at: string;
  /** The office moved the end day: the end day first booked. */
  original_end_day?: string | null;
}

export interface LeaveList {
  /** Waiting, booked or under way (one at a time). */
  open: LeaveOut | null;
  /** The last few closed ones, newest first. */
  past: LeaveOut[];
}

export type LeaveView = "waiting" | "booked" | "away" | "past";

/** A home leave as the hostel office sees it (GET /admin/leave). */
export interface AdminLeave {
  id: string;
  /** Null for a deleted account's leave. */
  student_id: string | null;
  name: string;
  email: string | null;
  roll_no: string | null;
  hostel: string | null;
  start_day: string;
  end_day: string;
  nights: number;
  destination: string;
  reason: string | null;
  /** IST: when the student declared a parent or guardian knows. */
  parent_knows_at: string;
  status: LeaveStatus;
  phase?: LeavePhase | null;
  called_parent: boolean;
  decided_by: string | null;
  decided_at: string | null;
  note: string | null;
  created_at: string;
  /** Once the leave started: its outing (a return is recorded on it). */
  outing_id?: string | null;
  expected_return_at?: string | null;
  /** The student's current profile contact, for an open leave only. */
  emergency_name: string | null;
  emergency_relation: string | null;
  emergency_phone: string | null;
  original_end_day?: string | null;
  /** A waiting leave: with the hostel's wardens, or passed to the head wardens. */
  waiting_on?: "warden" | "head_office" | null;
  /** Once the leave started: its outing in the Register's row shape. Null before. */
  outing?: AdminOuting | null;
}

export interface RecordLeavePage {
  items: AdminLeave[];
  /** A created_at (IST): pass as ?before= for older leaves. */
  next_before: string | null;
}

/** GET /admin/leave/past: closed leaves, newest closed first. */
export interface LeavePage {
  items: AdminLeave[];
  /** A closed_at (IST): pass as ?before= for older leaves. Null on the last page. */
  next_before: string | null;
}

/**
 * The hostel office of a student's outing. `phone` null: the hostel has no number yet, so the
 * student can ask the office to call them instead.
 */
export interface OfficeContact {
  hostel: string | null;
  name: string | null;
  phone: string | null;
}

/** POST /outings/current/help: who was told, and the office number to call. */
export interface HelpSent {
  office: OfficeContact | null;
  office_told: number;
  followers_told: number;
  contact_told: boolean;
}

/**
 * How an outing was closed. staff: the hostel office recorded or corrected the return.
 * unrecorded: closed when the student tapped out again on a later day, so when they came back
 * isn't known.
 */
export type InVia = "self" | "gate" | "staff" | "unrecorded";

/**
 * return: they came back at `returned_at` (an open outing). return_time: they came back at
 * `returned_at` instead (a closed one). cancel: the tap was a mistake, there was no trip.
 */
export type CorrectionKind = "return" | "return_time" | "cancel";

export interface Correction {
  id: string;
  kind: CorrectionKind;
  status: RequestStatus;
  /** IST (+05:30). Null for cancel. */
  returned_at: string | null;
  reason: string;
  /** The office made it (else the student asked). */
  by_staff: boolean;
  /** What the record said before, once applied. */
  old_returned_at: string | null;
  /** The office's reply to a student's ask. */
  note: string | null;
  created_at: string;
}

/** GET /campus: today's outing rules for this student (their hostel's, or the default). */
export interface TodayRules {
  day: string;
  day_type: DayType;
  /** "Weekday", "Sunday", or the holiday's name. */
  label: string;
  rule_set: string;
  hostel: string | null;
  /** IST (+05:30) */
  opens_at: string;
  return_by: string;
  max_minutes: number | null;
  /** Today needs an approved form... */
  needs_form: boolean;
  /** ...except from this time (IST): no form and no maximum, like a weekday evening. */
  no_form_from?: string | null;
}

export interface Campus {
  /** Null when no outing rules are set up yet. */
  curfew?: string | null;
  curfew_at?: string | null;
  today: TodayRules | null;
  /**
   * The leave UI shows: leave is switched on, or this student has an open leave. Missing (older
   * server): off.
   */
  leave_enabled?: boolean;
  /** New bookings are taken (the switch itself). Missing: read as leave_enabled. */
  leave_booking?: boolean;
}

/** Today's outing request for a day that needs approval (the form), as the student sees it. */
export interface OutingRequest {
  id: string;
  day: string;
  purpose: string;
  requested_minutes: number | null;
  status: RequestStatus;
  note: string | null;
  decided_at: string | null;
  created_at: string;
  used: boolean;
  /** Asked after an earlier approval that day was used: another outing the same day. */
  again?: boolean;
}

export interface Profile {
  hostel_id: string | null;
  hostel: string | null;
  /** Chosen once; after that only the hostel office can move the student. */
  hostel_locked?: boolean;
  phone: string | null;
  emergency_name: string | null;
  emergency_relation: string | null;
  emergency_phone: string | null;
  /** Optional: lets the student choose safe return at check-out. */
  emergency_email?: string | null;
}

export interface HostelChoice {
  id: string;
  name: string;
  rule_set: string;
}

export interface OutingPage {
  items: Outing[];
  next_before: string | null;
}

export interface OutingSummary {
  total: number;
  returned: number;
  returned_late: number;
  on_time_rate: number | null;
  currently: "in" | "out" | "overdue";
}

// ---------- live sharing ----------

/** GET /sessions/{id}/access-log: one read of the sharer's location, newest first. */
export interface AccessLogEntry {
  /** Null for an admin following up a late-return escalation. */
  viewer_id: string | null;
  viewer_name: string;
  kind: "user" | "guest" | "admin";
  /** The safe-return emergency contact, as the server knows it (a label can be copied). */
  contact: boolean;
  channel: string;
  viewed_at: string;
}

export type ViewerStatus = "pending" | "granted" | "revoked";

export interface Viewer {
  id: string;
  kind: "user" | "guest";
  name: string;
  /** The safe-return emergency contact, as the server knows it (a label can be copied). */
  contact: boolean;
  status: ViewerStatus;
  requested_at: string;
  granted_at: string | null;
  revoked_at: string | null;
}

/** The sharer's own view of a session. `status` is effective: past ends_at reads "ended". */
export interface ShareSession {
  id: string;
  source: "manual" | "tab_live" | "app" | "outing" | "pairing";
  ends_when: string;
  status: "active" | "ended" | "revoked";
  ends_at: string;
  created_at: string;
  ended_at: string | null;
  ended_reason: string | null;
  viewers: Viewer[];
}

/** A session someone shared with me. */
export interface Watching {
  id: string;
  sharer: { id: string; name: string };
  source: string;
  ends_at: string;
  /** The sharer's due-back time while they're out on an outing; null otherwise. */
  due_back_at?: string | null;
  /** Set when they said they're running late: the earlier due time. */
  original_due_at?: string | null;
}

// ---------- share contacts ----------

/** Another Lumiback account, as a share contact shows it. */
export interface Person {
  id: string;
  name: string;
  email: string;
}

/** Someone I invited, so I can pick them when I share. `person` is null until they accept. */
export interface OutgoingContact {
  id: string;
  /** The address first invited (an accepted row shows `person.email`). */
  email: string;
  status: "pending" | "accepted";
  person: Person | null;
  created_at: string;
  accepted_at: string | null;
}

/** Someone who invited me, so they can pick me when they share. */
export interface IncomingContact {
  id: string;
  owner: Person;
  status: "pending" | "accepted";
  created_at: string;
  accepted_at: string | null;
}

/** GET /contacts: both lists newest first. */
export interface Contacts {
  outgoing: OutgoingContact[];
  incoming: IncomingContact[];
}

export interface LiveLocation {
  lat: number;
  lng: number;
  accuracy_m: number;
  recorded_at: string;
  stale: boolean;
}

export interface JoinCode {
  /** Shown once; only its HMAC is stored. */
  code: string;
  expires_at: string;
}

export interface Redeemed {
  session_id: string;
  viewer_id: string;
  status: ViewerStatus;
  guest_token: string | null;
}

/** Result shape for Server Actions used with useActionState. */
export interface FormState {
  error: string | null;
  /** The API's code for the error, when it sent one (e.g. "login_locked"). */
  code?: string | null;
  notice?: string | null;
  /**
   * What the student typed, handed back after an error. React resets a form once its action
   * finishes; inputs use these as default values so nothing has to be typed twice.
   * Never includes passwords.
   */
  fields?: Record<string, string>;
  /** Forgot password only: the address a link was sent to (kept here, never in the URL). */
  sentTo?: string | null;
  /** Sign-up only: the address a code was sent to, so the page asks for it next. */
  registered?: string | null;
  /** The code was right but signing straight in was refused for now: sign in to continue. */
  verified?: string | null;
  /** Verify only: this answer is to "Send a new code", not to the code itself. */
  resent?: boolean;
  /** Sign-in only: the address is waiting for its code (kept here, never in the URL). */
  unverified?: string | null;
  /**
   * Which field the API's refusal is about (lib/field-errors.ts), and the sentence for it, so
   * the form can mark that input invalid and show the message under it.
   */
  fieldErrors?: Record<string, string>;
}

// ---------- admin ----------

export interface AdminOverview {
  out_now: number;
  overdue: number;
  scans_today: number;
  rejected_today: number;
  active_gates: number;
  pending_requests?: number;
  open_escalations?: number;
  /** Students' correction asks plus unrecorded returns to fix. */
  corrections?: number;
  /** Students who pressed Help, not yet handled. */
  open_help?: number;
  /**
   * The leave UI shows (the Leave section): leave is switched on, or this office's hostels have
   * any home leave on record. Missing (older server): off.
   */
  leave_enabled?: boolean;
  /** Home leave waiting for a decision, in this office's hostels. */
  pending_leave?: number;
  /** Students away on home leave and not yet due. */
  on_leave?: number;
  /** Admins only (empty for wardens): switched-on gates whose tablet went silent. */
  stale_kiosks?: { name: string; seen_at: string }[];
}

export interface AdminOuting {
  id: string;
  /** null (with email) for an outing kept after the student deleted their account. */
  student_id: string | null;
  /** Ends " (deleted account)" once the student deleted it. */
  name: string;
  email: string | null;
  roll_no: string | null;
  destination: string | null;
  /** IST (+05:30) */
  left_at: string;
  expected_return_at: string;
  status: OutingStatus;
  late_minutes: number;
  out_via: "self" | "gate";
  out_gate: string | null;
  hostel?: string | null;
  /** IST; set once they're back (the late-today list includes returned latecomers). */
  returned_at?: string | null;
  /** The answer to the "are you OK?" alert, if any. */
  late_reply?: LateReply | null;
  /** An outing on a day that needs approval, which an admin approved. */
  on_request?: boolean;
  in_via?: InVia | null;
  /** "Running late?": the due time before the student moved it (expected_return_at is the new one). */
  original_return_at?: string | null;
  running_late_minutes?: number | null;
  running_late_reason?: string | null;
  running_late_at?: string | null;
  /** This outing is the student's home leave. */
  home_leave?: LeaveBrief | null;
}

/** GET /admin/corrections: a student's ask, with the outing as it stands. */
export interface CorrectionAsk {
  correction: Correction;
  outing: AdminOuting;
}

export interface CorrectionQueue {
  /** Oldest first. */
  asks: CorrectionAsk[];
  /** Returns the gate never saw (in_via "unrecorded"), from the last 30 days. */
  unrecorded: AdminOuting[];
}

export type ScanResult =
  "accepted" | "bad_code" | "gate_off" | "too_far" | "weak_gps" | "mock_gps" | "not_allowed";

export interface AdminScan {
  id: number;
  /** For a link to their record; null once the account was deleted. Missing (older server). */
  student_id?: string | null;
  name: string;
  roll_no: string | null;
  gate: string | null;
  direction: "out" | "in";
  result: ScanResult;
  distance_m: number | null;
  accuracy_m: number | null;
  scanned_at: string;
}

export interface AdminScanPage {
  items: AdminScan[];
  next_before: number | null;
}

export interface Gate {
  id: string;
  name: string;
  lat: number;
  lng: number;
  radius_m: number;
  active: boolean;
  created_at: string;
  /** Some scan or outing names it, so it stays for the records. Missing (older server): used. */
  used?: boolean;
  /** Admins only (null for wardens): when the gate's kiosk tablet last asked for a code, IST. */
  kiosk_seen_at?: string | null;
  /**
   * Admins only. ok: seen in the last few minutes; stale: not for longer; never: no tablet has
   * opened this gate's kiosk; quiet: inside the kiosks' quiet hours.
   */
  kiosk?: KioskHealth | null;
}

export type KioskHealth = "ok" | "stale" | "never" | "quiet";

export interface GateCreated {
  gate: Gate;
  /** Shown once; only its hash is stored. */
  kiosk_token: string;
}

/** A one-time code that pairs a gate's tablet (typed on /kiosk). Only its hash is stored. */
export interface KioskPairingCode {
  gate_name: string;
  code: string;
  expires_at: string;
}

export interface CampusSettings {
  /** "HH:MM", IST. Superseded by rule sets. */
  curfew: string | null;
  scan_retention_days: number;
  /** Kiosk quiet hours, "HH:MM" IST: both set, or both null (always on). May cross midnight. */
  kiosk_quiet_from?: string | null;
  kiosk_quiet_until?: string | null;
  /** Follow-up timings in minutes (5 to 240). Optional while an older API leaves them out. */
  request_remind_minutes?: number;
  request_backup_minutes?: number;
  escalation_realert_minutes?: number;
  escalation_takeover_minutes?: number;
  /** Multi-day home leave switched on. Optional while an older API leaves it out. */
  leave_enabled?: boolean;
}

// ---------- audit log, a student's record ----------

/** GET /admin/audit: one change an admin or the office made. Actor fields null once deleted. */
export interface AuditEntry {
  id: number;
  /** IST */
  at: string;
  actor_name: string | null;
  actor_email: string | null;
  actor_role: Role | null;
  /** "gate:create", "settings", ...: the area, then what was done. */
  action: string;
  target: string;
}

export interface AuditPage {
  items: AuditEntry[];
  /** An entry id: pass as ?before= for older ones. */
  next_before: number | null;
}

/** GET /admin/students/{id}: who they are and their record in numbers. */
export interface StudentRecord {
  student: OfficeStudent;
  outings: number;
  late: number;
  open_escalations: number;
  requests: number;
  /** Home leaves booked from the viewer's hostels, any status. Missing: 0. */
  leaves?: number;
}

export interface RecordEscalation {
  created_at: string;
  resolved_at: string | null;
  /** The staff member's name; null while open, or once their account is gone. */
  resolved_by: string | null;
  note: string | null;
}

export interface RecordOuting extends AdminOuting {
  purpose: string | null;
  /** Oldest first. */
  corrections: Correction[];
  escalation: RecordEscalation | null;
}

export interface RecordOutingPage {
  items: RecordOuting[];
  /** A left_at (IST): pass as ?before= for older outings. */
  next_before: string | null;
}

export interface RecordRequestPage {
  items: AdminRequest[];
  /** A created_at (IST): pass as ?before= for older requests. */
  next_before: string | null;
}

// ---------- outing rules (admin) ----------

export type DayType = "weekday" | "saturday" | "sunday" | "holiday";
export type LateReply = "on_my_way" | "safe";

export interface DayRule {
  day_type: DayType;
  /** "HH:MM", IST */
  opens_at: string;
  return_by: string;
  max_minutes: number | null;
  needs_form: boolean;
  /** Form days: "HH:MM" from which no form is needed. */
  no_form_from: string | null;
}

export interface RuleSet {
  id: string;
  name: string;
  is_default: boolean;
  hostels: string[];
  days: DayRule[];
}

export interface Hostel {
  id: string;
  name: string;
  rule_set_id: string;
  rule_set: string;
  warden_name: string | null;
  warden_phone: string | null;
  students: number;
}

export interface Holiday {
  /** "YYYY-MM-DD" */
  day: string;
  name: string;
}

export type RequestStatus = "pending" | "approved" | "declined" | "cancelled";

export interface AdminRequest {
  id: string;
  student_id: string;
  name: string;
  email: string;
  roll_no: string | null;
  hostel: string | null;
  day: string;
  purpose: string;
  phone: string;
  emergency_name: string;
  emergency_relation: string;
  emergency_phone: string;
  requested_minutes: number | null;
  max_minutes: number | null;
  status: RequestStatus;
  note: string | null;
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
  used: boolean;
  /** Another outing the same day, asked after an earlier approval was used. */
  again?: boolean;
}

export interface LastSeen {
  kind: "live" | "gate";
  at: string;
  /** Null for a "live" share that only has a faked (mock) location: see `mock_since`. */
  lat: number | null;
  lng: number | null;
  accuracy_m: number | null;
  gate: string | null;
  mock_since: string | null;
}

export interface Escalation {
  id: string;
  created_at: string;
  /** Ends " (deleted account)" once the student deleted it; email is then null. */
  name: string;
  email: string | null;
  roll_no: string | null;
  hostel: string | null;
  warden_name: string | null;
  warden_phone: string | null;
  phone: string | null;
  emergency_name: string | null;
  emergency_relation: string | null;
  emergency_phone: string | null;
  destination: string | null;
  purpose: string | null;
  left_at: string;
  expected_return_at: string;
  /** Late back from home leave, not from an outing (absent from an older API). */
  home_leave?: boolean;
  /** IST; set once the student is back, even while the escalation is still open. */
  returned_at?: string | null;
  late_minutes: number;
  alert_at: string | null;
  late_reply: LateReply | null;
  late_replied_at: string | null;
  last_seen: LastSeen | null;
  resolved_by: string | null;
  resolved_at: string | null;
  note: string | null;
  /** Who said "I'm on it" (null: nobody yet). */
  claimed_by?: string | null;
  claimed_by_me?: boolean;
  claimed_at?: string | null;
  /** When nobody claimed it in time and it went to the head wardens. */
  handed_over_at?: string | null;
  /** How many times the office was alerted again while nobody had it. */
  realerts?: number;
  /** The office's calls, oldest first. */
  calls?: EscalationCall[];
}

export type CallOutcomeName = "reached_student" | "reached_contact" | "no_answer" | "left_message";

export interface EscalationCall {
  at: string;
  /** The staff member's name (null once their account is gone). */
  by: string | null;
  outcome: CallOutcomeName;
  note: string | null;
}

/** GET /admin/help: a student who pressed Help while out. */
export interface HelpRequest {
  id: string;
  created_at: string;
  student_id: string;
  name: string;
  roll_no: string | null;
  phone: string | null;
  hostel: string | null;
  /** The one fix sent with it; null if none, or a day after. */
  lat: number | null;
  lng: number | null;
  accuracy_m: number | null;
  mocked: boolean;
  /** The outing it was sent from has ended. */
  returned: boolean;
  handled_by: string | null;
  handled_at: string | null;
  note: string | null;
}

export interface AdminUser {
  id: string;
  name: string;
  email: string;
  roll_no: string | null;
  role: Role;
  /** A warden's hostels. */
  hostel_ids: string[];
  hostels: string[];
  /** The hostel they live in (students), so the office can move them. */
  home_hostel_id?: string | null;
  home_hostel?: string | null;
  phone?: string | null;
  /**
   * invited: added (CSV or one at a time), no password chosen yet; reset: an admin sent a
   * password link; off: the hostel office turned the account off.
   */
  account?: AccountState;
}

export type AccountState = "active" | "invited" | "reset" | "off";

/** GET /admin/students: someone the office looks after (a warden: their hostels' students). */
export interface OfficeStudent {
  id: string;
  name: string;
  email: string;
  roll_no: string | null;
  role: Role;
  hostel_id: string | null;
  hostel: string | null;
  phone: string | null;
  emergency_name: string | null;
  emergency_relation: string | null;
  emergency_phone: string | null;
  status: "in" | "out" | "overdue";
  account: AccountState;
}

// ---------- adding students from a CSV, set-password links ----------

export type ImportRowStatus = "new" | "exists" | "error" | "added";

export interface StudentImportRow {
  /** The line in the file, counting the header as line 1. */
  line: number;
  student_id: string;
  name: string;
  email: string;
  /** For a warden, the hostel they look after; otherwise the hostel they live in. */
  hostel: string | null;
  /** The account's role: student unless the file's role column says otherwise. */
  role?: Role;
  status: ImportRowStatus;
  error: string | null;
}

/** POST /admin/students/import. `added` is 0 and `new` counts the rows to add until confirmed. */
export interface StudentImportResult {
  rows: StudentImportRow[];
  added: number;
  new: number;
  existing: number;
  errors: number;
}

/** POST /admin/users/{id}/password-link. reset: the old password stopped working. */
export interface PasswordLinkSent {
  kind: "invite" | "reset";
  email: string;
}

/** POST /auth/password-link: whose link this is. invite: a new account, otherwise a reset. */
export interface PasswordLinkInfo {
  name: string;
  email: string;
  invite: boolean;
}

/** What a gate kiosk shows (GET /kiosk/qr). */
export interface KioskCode {
  gate_id: string;
  gate_name: string;
  qr: string;
  refresh_at: string;
}

/** One hostel's numbers, or the campus's, for a report's days (GET /admin/reports). Counts
 * only: a report never names a student. */
export interface ReportStats {
  outings: number;
  gate_out: number;
  self_out: number;
  /** Came back with a recorded time. */
  back: number;
  returned_late: number;
  /** returned_late / back, 0 to 1; null with nobody back. */
  late_rate: number | null;
  median_minutes_late: number | null;
  escalations: number;
  requests_approved: number;
  requests_declined: number;
  running_late: number;
  /** Home leave, counted on its own (none of the numbers above include it). Missing: none. */
  leave?: ReportLeaveStats;
}

/** Home leave that starts in the report's range, by the hostel it was booked from. */
export interface ReportLeaveStats {
  /** Every booking, any status. */
  booked: number;
  approved: number;
  declined: number;
  /** Started (a mistaken tap the office cancelled doesn't count). */
  taken: number;
  back: number;
  returned_late: number;
  /** returned_late / back, 0 to 1; null with nobody back. */
  late_rate: number | null;
  /** Escalations opened in the range on leave outings. */
  escalations: number;
}

export interface ReportHostel extends ReportStats {
  /** Null: students who hadn't chosen a hostel. */
  hostel_id: string | null;
  hostel: string;
}

export interface ReportWeek {
  /** The Monday, YYYY-MM-DD (IST). */
  week_start: string;
  /** How many of its days are inside the report's range (1 to 7). */
  days: number;
  outings: number;
  returned_late: number;
}

export interface Report {
  start: string;
  end: string;
  /** False for a warden: `total` adds up their hostels only, not the campus. */
  every_hostel: boolean;
  hostels: ReportHostel[];
  total: ReportStats;
  weeks: ReportWeek[];
}

/**
 * One group of the same error from the website, the app or the API itself ("server": a crash
 * or a failed sweep step; GET /errors, developers).
 */
export interface ErrorGroup {
  id: number;
  message: string;
  top_frame: string | null;
  stack: string | null;
  route: string | null;
  platform: "web" | "android" | "ios" | "server";
  app_version: string | null;
  count: number;
  first_seen_at: string;
  last_seen_at: string;
  /** The latest report came from a signed-in session (never who). */
  signed_in: boolean;
}

export interface ErrorGroupList {
  items: ErrorGroup[];
}

// ---------- the hostel board (backend/app/api/board.py) ----------

export type BoardCategory = "timings" | "mess" | "laundry" | "maintenance" | "general";

/** A post as a student reads it (GET /board). Times are IST (+05:30). */
export interface BoardPost {
  id: number;
  category: BoardCategory;
  title: string;
  /** Plain text with LF line breaks: render as a text node with white-space: pre-line. */
  body: string;
  /** "Hostel office, <hostel>", "Hostel office" (several hostels) or "Campus office" (all). */
  from_label: string;
  created_at: string;
  expires_at: string;
  seen: boolean;
}

export interface BoardHostel {
  id: string;
  name: string;
}

export type BoardStatus = "active" | "ended" | "withdrawn";

/** A post as the hostel office lists it (GET /admin/board). */
export interface StaffBoardPost {
  id: number;
  category: BoardCategory;
  title: string;
  body: string;
  from_label: string;
  created_at: string;
  expires_at: string;
  status: BoardStatus;
  all_hostels: boolean;
  /** Sorted by name; [] for all hostels, or once every target hostel was deleted. */
  hostels: BoardHostel[];
  /** "You", or the author's role then ("Warden", "Head warden", "Admin"). */
  author: string;
  /** Students it was for when sent. */
  students: number;
  /** Of those still in its audience, how many opened it; null under 5 students. */
  seen: number | null;
  can_withdraw: boolean;
}

/** GET /admin/board/reach: who a post would be for now. */
export interface BoardReach {
  students: number;
  devices: number;
}

/** GET /admin/board/draft: a timings post written from the outing rules. */
export interface BoardDraft {
  title: string;
  body: string;
  category: "timings";
  /** Over what a post may hold: the sender trims it first. */
  too_long: boolean;
}

/** POST /admin/board: the new post's id and who it reached. */
export interface BoardSent {
  id: number;
  students: number;
  devices: number;
}
