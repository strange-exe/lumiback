/** Shapes returned by the FastAPI backend (see backend/app/schemas.py; mirrors apps/web). */

export interface User {
  id: string;
  name: string;
  email: string;
  roll_no: string | null;
  hostel: string | null;
  email_verified: boolean;
  created_at: string;
  /** Wardens (their hostels) and admins (every hostel) also get the hostel office. */
  role?: Role;
  /**
   * Set while a developer views the app as a role (then `role` is that role too): the account
   * really signed in is a developer's. Null or absent otherwise.
   */
  viewing_as?: ViewAsRole | null;
}

/** Warden: their assigned hostels. Head warden: every hostel, plus the outing rules.
 * Admin: everything, including gates, roles and settings. Developer: an admin who can also
 * view the app as another role (read-only); granted only by a server script. */
export type Role = "student" | "warden" | "head_warden" | "admin" | "developer";

/** The roles a developer can view the app as (the X-View-As-Role header). */
export type ViewAsRole = Exclude<Role, "developer">;

export interface TokenPair {
  access_token: string;
  token_type: "bearer";
  expires_in: number;
  refresh_token: string;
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
  /** "gate": scanned at a gate with a GPS check; "self": logged in the app. */
  out_via: "self" | "gate";
  in_via: InVia | null;
  /** The answer to "you're late, are you OK?". */
  late_reply?: "on_my_way" | "safe" | null;
  /** Safe return: the share the emergency contact follows until the student is back. */
  safe_return_session_id?: string | null;
  /** The latest correction (asked by the student or made by the office), if any. */
  correction?: Correction | null;
  /** Only on the current outing: who to call while out or late (null: no hostel known). */
  office?: OfficeContact | null;
  /** "Running late?": the due time before the student moved it (null: never moved). Optional
   * here and below: an older server leaves these out. */
  original_return_at?: string | null;
  running_late_minutes?: 15 | 30 | 60 | null;
  running_late_reason?: string | null;
  running_late_at?: string | null;
  /** What the student can choose now (a subset of 15, 30, 60); [] or absent: no control. */
  running_late_choices?: number[];
  /** This outing is a home leave, due back on its end day (absent from an older server). */
  home_leave?: LeaveBrief | null;
}

// ---------- home leave (backend api/home_leave.py) ----------

export type LeaveStatus = "pending" | "approved" | "declined" | "cancelled" | "expired";
/** Derived by the server from the leave's outing: approved and not started (booked), away and
 * not yet due, overdue, or back. Null: not approved. */
export type LeavePhase = "booked" | "away" | "overdue" | "back";

/** The home leave an outing is (on the outing and a gate scan's answer). */
export interface LeaveBrief {
  id: string;
  /** IST calendar days, YYYY-MM-DD. */
  start_day: string;
  end_day: string;
}

/** A student's own home leave (GET /leave, POST /leave). */
export interface Leave {
  id: string;
  start_day: string;
  end_day: string;
  nights: number;
  destination: string;
  reason: string | null;
  status: LeaveStatus;
  phase: LeavePhase | null;
  /** The office's, e.g. why it was declined. */
  note: string | null;
  decided_at: string | null;
  created_at: string;
  /** The office moved the end day: the end day first booked. */
  original_end_day: string | null;
}

/** GET /leave: the open leave (waiting, booked or under way) and the last few closed ones. */
export interface LeaveList {
  open: Leave | null;
  past: Leave[];
}

/** POST /leave */
export interface LeaveBody {
  start_day: string;
  end_day: string;
  destination: string;
  reason: string | null;
  parent_knows: true;
}

/** A home leave as the hostel office sees it (GET /admin/leave, and a student's record). */
export interface OfficeLeave {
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
  /** When the student declared a parent knows. */
  parent_knows_at: string;
  status: LeaveStatus;
  phase: LeavePhase | null;
  called_parent: boolean;
  decided_by: string | null;
  decided_at: string | null;
  note: string | null;
  created_at: string;
  /** Once the leave started. */
  outing_id: string | null;
  expected_return_at: string | null;
  /** The student's current profile contact, for an open leave only. */
  emergency_name: string | null;
  emergency_relation: string | null;
  emergency_phone: string | null;
  original_end_day: string | null;
  /** A pending leave: with the hostel's wardens, or with the head wardens. */
  waiting_on: "warden" | "head_office" | null;
  /** The leave's outing once it started, as the Register shows it (null before; absent from
   * an older server). */
  outing?: OfficeOuting | null;
}

export type LeaveView = "waiting" | "booked" | "away" | "past";

export interface RecordLeavePage {
  items: OfficeLeave[];
  next_before: string | null;
}

/** GET /admin/leave/past: closed leave, newest closed first, a page at a time. */
export interface LeavePage {
  items: OfficeLeave[];
  next_before: string | null;
}

// ---------- calling the office and Help (a student who is out) ----------

/** The outing's hostel and its office number. `phone` null: no number yet, so the student
 * can ask the office to call them instead. */
export interface OfficeContact {
  hostel: string | null;
  name: string | null;
  phone: string | null;
}

/** The one location fix sent with a help alert. */
export interface HelpFix {
  lat: number;
  lng: number;
  accuracy_m: number;
  mocked: boolean;
}

/** POST /outings/current/help */
export interface HelpSent {
  office: OfficeContact | null;
  /** Wardens and head wardens told. */
  office_told: number;
  /** People the student shares their location with. */
  followers_told: number;
  /** The emergency contact was emailed. */
  contact_told: boolean;
}

/** How a return was recorded. staff: the hostel office recorded or corrected it. unrecorded:
 * closed when the student tapped out again on a later day, so when they came back is unknown. */
export type InVia = "self" | "gate" | "staff" | "unrecorded";

// ---------- outing corrections ----------

/** return: close an open outing at a time. return_time: change a closed outing's return.
 * cancel: the tap was a mistake and the trip didn't happen. */
export type CorrectionKind = "return" | "return_time" | "cancel";

export interface Correction {
  id: string;
  kind: CorrectionKind;
  status: RequestStatus;
  /** ISO, IST offset; null for a cancel. */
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

/** POST /outings/{id}/correction and /admin/outings/{id}/correction */
export interface CorrectionBody {
  kind: CorrectionKind;
  returned_at?: string;
  reason: string;
}

// ---------- outing rules ----------

export type DayType = "weekday" | "saturday" | "sunday" | "holiday";

/** GET /campus: today's outing rules for this student (their hostel's, or the default). */
export interface TodayRules {
  day: string;
  day_type: DayType;
  /** "Weekday", "Sunday", or the holiday's name. */
  label: string;
  rule_set: string;
  hostel: string | null;
  /** ISO, IST offset */
  opens_at: string;
  return_by: string;
  max_minutes: number | null;
  /** Today needs an approved form... */
  needs_form: boolean;
  /** ...except from this time (ISO, IST): no form and no maximum, like a weekday evening. */
  no_form_from?: string | null;
}

export interface Campus {
  /** Legacy single curfew; null (or absent) when the outing rules aren't set up. Unused here. */
  curfew?: string | null;
  curfew_at?: string | null;
  /** Null when the outing rules aren't set up. */
  today: TodayRules | null;
  /** The leave area shows: home leave is switched on, or this student has an open leave
   * (absent from an older server: off). */
  leave_enabled?: boolean;
  /** New bookings are taken: the switch itself (absent from an older server: read as
   * leave_enabled). */
  leave_booking?: boolean;
}

export type RequestStatus = "pending" | "approved" | "declined" | "cancelled";

/** Today's outing request (the form), on a day that needs approval (currently Sundays and holidays). */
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
  again: boolean;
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
  /** Optional: lets the student choose safe return when they go out. */
  emergency_email?: string | null;
}

export interface HostelChoice {
  id: string;
  name: string;
  rule_set: string;
}

export interface AccessLogEntry {
  viewer_id: string | null;
  viewer_name: string;
  kind: "user" | "guest" | "admin";
  /** The safe-return emergency contact, as the server knows it. */
  contact: boolean;
  channel: string;
  viewed_at: string;
}

/** POST /gates/scan */
export interface GateScanned {
  direction: "out" | "in";
  gate: string;
  outing: Outing;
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

/** An account on either end of a share contact (the backend's `Person`; `Person` below is the
 * office's view of an account). */
export interface ContactPerson {
  id: string;
  name: string;
  email: string;
}

/** Someone I invited, so I can pick them when I share. `person` is null until they accept. */
export interface OutgoingContact {
  id: string;
  /** The address first invited; an accepted contact shows `person.email` instead. */
  email: string;
  status: "pending" | "accepted";
  person: ContactPerson | null;
  created_at: string;
  accepted_at: string | null;
}

/** Someone who invited me, so they can pick me when they share. */
export interface IncomingContact {
  id: string;
  owner: ContactPerson;
  status: "pending" | "accepted";
  created_at: string;
  accepted_at: string | null;
}

/** GET /contacts: both lists newest first. */
export interface Contacts {
  outgoing: OutgoingContact[];
  incoming: IncomingContact[];
}

/** A session someone shared with me. */
export interface Watching {
  id: string;
  sharer: { id: string; name: string };
  source: string;
  ends_at: string;
  /** The sharer's due-back time while they're out on an outing (absent from an older server). */
  due_back_at?: string | null;
  /** Set when they said they're running late: the earlier due time. */
  original_due_at?: string | null;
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

export interface Registered {
  email: string;
  code_expires_in_minutes: number;
}

// ---------- the hostel office (admins and wardens; the API limits a warden to their hostels) ----------

export type LateReply = "on_my_way" | "safe";

export interface OfficeOverview {
  out_now: number;
  overdue: number;
  pending_requests: number;
  open_escalations: number;
  /** Students' correction asks plus unrecorded returns to fix. */
  corrections: number;
  /** Students who pressed Help, not yet handled (absent from an older server). */
  open_help?: number;
  /** The Leave section shows (home leave is switched on, or there is home leave on record in
   * the viewer's hostels), leave requests waiting for a decision, and students away on leave
   * and not yet due. Absent from an older server. */
  leave_enabled?: boolean;
  pending_leave?: number;
  on_leave?: number;
  /** Admins only (empty for wardens; absent from an older server): switched-on gates whose
   * tablet went silent. */
  stale_kiosks?: { name: string; seen_at: string }[];
}

export interface OfficeOuting {
  id: string;
  /** Null (with `email`) for an outing kept after the student deleted their account; `name`
   * then ends " (deleted account)". */
  student_id: string | null;
  name: string;
  email: string | null;
  roll_no: string | null;
  hostel?: string | null;
  destination: string | null;
  left_at: string;
  expected_return_at: string;
  returned_at?: string | null;
  status: OutingStatus;
  late_minutes: number;
  out_via: "self" | "gate";
  out_gate: string | null;
  in_via?: InVia | null;
  late_reply?: LateReply | null;
  /** The student said they're running late: the due time before (expected_return_at is the
   * moved one), by how much, why, and when. Absent from an older server. */
  original_return_at?: string | null;
  running_late_minutes?: number | null;
  running_late_reason?: string | null;
  running_late_at?: string | null;
  /** This outing is the student's home leave (absent from an older server). */
  home_leave?: LeaveBrief | null;
}

/** GET /admin/corrections */
export interface CorrectionQueue {
  asks: { correction: Correction; outing: OfficeOuting }[];
  /** Closed when the student tapped out again on a later day: when they came back is unknown. */
  unrecorded: OfficeOuting[];
}

export interface OfficeRequest {
  id: string;
  /** The day it's for (YYYY-MM-DD, IST). */
  day?: string;
  name: string;
  roll_no: string | null;
  hostel: string | null;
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
  /** Another outing after the student's approved one today was used. */
  again: boolean;
}

export interface LastSeen {
  kind: "live" | "gate";
  at: string;
  lat: number | null;
  lng: number | null;
  accuracy_m: number | null;
  gate: string | null;
  mock_since: string | null;
}

export interface Escalation {
  id: string;
  /** Ends " (deleted account)" once the student deleted their account (email is then null). */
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
  left_at: string;
  expected_return_at: string;
  returned_at?: string | null;
  late_minutes: number;
  alert_at: string | null;
  late_reply: LateReply | null;
  last_seen: LastSeen | null;
  resolved_by: string | null;
  resolved_at: string | null;
  note: string | null;
  /** Who said "I'm on it" (null: nobody yet). Optional: an older server leaves these out. */
  claimed_by?: string | null;
  claimed_by_me?: boolean;
  claimed_at?: string | null;
  /** When nobody took it in time and it went to the head wardens. */
  handed_over_at?: string | null;
  /** Re-alerts sent while nobody had it. */
  realerts?: number;
  /** The office's calls, oldest first. */
  calls?: EscalationCall[];
}

export type CallOutcome = "reached_student" | "reached_contact" | "no_answer" | "left_message";

export interface EscalationCall {
  at: string;
  /** The staff member's name (null: their account is gone). */
  by: string | null;
  outcome: CallOutcome;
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
  /** The fix sent with it; null if the phone gave none, or a day later (cleared). */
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
  /** Right now. */
  status: "in" | "out" | "overdue";
  account: AccountState;
}

/** GET /admin/students/{id}: a student's history at the top: who, and their record in numbers
 * (outings and late ones in the viewer's hostels). */
export interface StudentRecord {
  student: OfficeStudent;
  outings: number;
  late: number;
  open_escalations: number;
  requests: number;
  /** Home leaves booked from the viewer's hostels, any status (absent from an older server:
   * read as 0). */
  leaves?: number;
}

/** An outing in a student's history, with its corrections (oldest first) and late follow-up. */
export interface RecordOuting extends OfficeOuting {
  purpose: string | null;
  on_request?: boolean;
  corrections: Correction[];
  escalation: {
    created_at: string;
    resolved_at: string | null;
    /** The staff member's name; null while open, or once their account is gone. */
    resolved_by: string | null;
    note: string | null;
  } | null;
}

/** Pages of a student's history; pass `next_before` back as `before` for older ones. */
export interface RecordOutingPage {
  items: RecordOuting[];
  next_before: string | null;
}
export interface RecordRequestPage {
  items: OfficeRequest[];
  next_before: string | null;
}

/** invited: added by the office, hasn't chosen a password yet; reset: a password link was
 * sent and they haven't chosen a new one yet; off: turned off by the hostel office (can't sign
 * in, history kept). */
export type AccountState = "active" | "invited" | "reset" | "off";

/** GET /admin/students?account=: only people who haven't set up, or only accounts turned off. */
export type AccountFilter = "invited" | "off";

/** PATCH /admin/users/{id}: only the fields sent change; null clears a roll no. or phone. The
 * email is for admins only. */
export interface AccountEdit {
  name?: string;
  email?: string;
  roll_no?: string | null;
  phone?: string | null;
}

/** The /admin/users shape, returned by the account controls. */
export interface AdminUser {
  id: string;
  name: string;
  email: string;
  roll_no: string | null;
  role: Role;
  hostel_ids: string[];
  hostels: string[];
  home_hostel_id: string | null;
  home_hostel: string | null;
  account: AccountState;
}

/** POST /admin/people (admins only): one person, checked like a row of the CSV import. */
export interface NewPerson {
  name: string;
  role: Role;
  student_id?: string;
  email?: string;
  /** A student's hostel; the hostel a warden looks after. */
  hostel_id?: string;
  phone?: string;
  parent_name?: string;
  parent_phone?: string;
}

/** POST /admin/people's reply (a CSV import row, status "added"). */
export interface PersonAdded {
  line: number;
  student_id: string;
  name: string;
  email: string;
  hostel: string | null;
  status: "new" | "exists" | "error" | "added";
  error: string | null;
  role: Role;
}

/** POST /admin/users/{id}/password-link. reset: their old password stopped working. */
export interface PasswordLinkSent {
  kind: "invite" | "reset";
  email: string;
}

export interface OfficeHostel {
  id: string;
  name: string;
  rule_set_id: string;
  rule_set: string;
  warden_name: string | null;
  warden_phone: string | null;
  students: number;
}

export interface DayRule {
  day_type: "weekday" | "saturday" | "sunday" | "holiday";
  opens_at: string;
  return_by: string;
  max_minutes: number | null;
  needs_form: boolean;
  no_form_from: string | null;
}

export interface RuleSet {
  id: string;
  name: string;
  is_default: boolean;
  hostels: string[];
  days: DayRule[];
}

export interface Holiday {
  day: string;
  name: string;
}

/** Why a gate scan was accepted or refused (backend ScanResult). */
export type ScanResult =
  "accepted" | "bad_code" | "gate_off" | "too_far" | "weak_gps" | "mock_gps" | "not_allowed";

/** One gate scan in the office's log; only the distance from the gate, never a location. */
export interface OfficeScan {
  id: number;
  /** For their history; null once the account was deleted. Missing from an older server. */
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

export interface OfficeScanPage {
  items: OfficeScan[];
  /** Pass as `before` for the next, older page; null on the last page. */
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
}

export interface GateCreated {
  gate: Gate;
  /** Shown once: the kiosk link's secret. */
  kiosk_token: string;
}

/** A one-time code typed on the gate's tablet to pair it (only its hash is stored). */
export interface KioskPairingCode {
  gate_name: string;
  code: string;
  expires_at: string;
}

export interface Person {
  id: string;
  name: string;
  email: string;
  roll_no: string | null;
  role: Role;
  hostel_ids: string[];
  hostels: string[];
}

/** One place this account is signed in (GET /auth/devices, most recently active first). */
export interface Device {
  id: string;
  /** Null: signed in before devices were named, or not recognised ("Unknown device"). */
  device: string | null;
  signed_in_at: string;
  last_active_at: string;
  /** The device asking. False on every row when this phone signed in before the update. */
  current: boolean;
}

/** POST /auth/devices/sign-out-others */
export interface SignedOutOthers {
  signed_out: number;
}

/** POST /auth/change-password */
export interface PasswordChanged {
  /** How many other devices were signed out. */
  signed_out: number;
  /** False when this phone signed in before devices had ids: it was signed out too. */
  still_signed_in: boolean;
}

/** The hostel board (backend api/board.py). */
export type BoardCategory = "timings" | "mess" | "laundry" | "maintenance" | "general";

/** One post on a student's board (GET /board). `body` is plain text with LF line breaks. */
export interface BoardPost {
  id: number;
  category: BoardCategory;
  title: string;
  body: string;
  /** "Hostel office, <name>", "Hostel office" or "Campus office". */
  from_label: string;
  created_at: string;
  expires_at: string;
  seen: boolean;
}

/** GET /board: active posts, newest first, at most 30 ([] for anyone but a student). */
export interface BoardList {
  posts: BoardPost[];
}

export type BoardStatus = "active" | "ended" | "withdrawn";

/** One post in the office's list (GET /admin/board). */
export interface StaffBoardPost extends Omit<BoardPost, "seen"> {
  status: BoardStatus;
  all_hostels: boolean;
  hostels: { id: string; name: string }[];
  author: "You" | "Warden" | "Head warden" | "Admin" | "Developer";
  /** Students it was for when sent. */
  students: number;
  /** Null below 5 students (the privacy floor). */
  seen: number | null;
  can_withdraw: boolean;
}

/** GET /admin/board: newest first, at most 50, in this office's scope. */
export interface StaffBoardList {
  posts: StaffBoardPost[];
}

/** POST /admin/board */
export interface BoardPostBody {
  category: BoardCategory;
  title: string;
  body: string;
  hostel_ids: string[];
  all_hostels: boolean;
  expires_in_days: 1 | 3 | 7 | 30 | 60;
  replace_timings: boolean;
}

/** GET /admin/board/reach, and what POST /admin/board answers besides the id. */
export interface BoardReach {
  students: number;
  devices: number;
}

/** POST /admin/board's answer. */
export interface BoardSent extends BoardReach {
  id: number;
}

/** GET /admin/board/draft */
export interface BoardDraft {
  title: string;
  body: string;
  category: "timings";
  too_long: boolean;
}
