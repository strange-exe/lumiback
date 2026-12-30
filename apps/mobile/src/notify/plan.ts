/**
 * What to notify about, as pure functions (no Expo imports) so they are unit-tested.
 * notify.ts turns these plans into real notifications.
 */
import { formatTime } from "@/lib/time";

export const RETURN_SOON = "lumiback-return-soon";
export const RETURN_DUE = "lumiback-return-due";
const SOON_MS = 10 * 60_000;

export interface Reminder {
  id: typeof RETURN_SOON | typeof RETURN_DUE;
  at: Date;
  title: string;
  body: string;
}

/**
 * Reminders for an open outing: 10 minutes before and at the planned return, future ones only.
 * `leave`: the outing is a home leave. It ends only at the gate or by the office (the server
 * refuses "I'm back"), so its reminders say that, worded like the server's "Home leave ends
 * today" (backend/app/services/alerts.py). Both fire on the end day, so the time is enough.
 */
export function returnReminders(
  expectedReturnAt: string | null,
  now: number,
  leave = false,
): Reminder[] {
  if (!expectedReturnAt) return [];
  const due = new Date(expectedReturnAt).getTime();
  const back = formatTime(expectedReturnAt);
  const onLeave = "Scan in at the gate when you arrive. Delayed? Call the hostel office.";
  const all: Reminder[] = leave
    ? [
        {
          id: RETURN_SOON,
          at: new Date(due - SOON_MS),
          title: `Your home leave ends at ${back}`,
          body: onLeave,
        },
        {
          id: RETURN_DUE,
          at: new Date(due),
          // Not "ended": a leave ends when the student scans in, or the office records it.
          title: "You're due back from home leave now",
          body: onLeave,
        },
      ]
    : [
        {
          id: RETURN_SOON,
          at: new Date(due - SOON_MS),
          title: `Heading back? You're due at ${back}`,
          // Return times can't be extended: the reminders only say when, and what late means.
          body: "Start heading back now. Coming in after that is recorded as late.",
        },
        {
          id: RETURN_DUE,
          at: new Date(due),
          title: "You're due back now",
          body: "Tap in at the gate, or tap I'm back in Lumiback once you're in.",
        },
      ];
  return all.filter((r) => r.at.getTime() > now + 5_000);
}

/**
 * Android's descriptions of the two channels that also carry home leave messages (the morning
 * "Home leave ends today" on return-reminders; decisions and changed dates on share-status,
 * backend/app/services/alerts.py). Leave is named only when the campus has it switched on.
 */
export function channelCopy(leave: boolean): { reminders: string; status: string } {
  return leave
    ? {
        reminders: "Before and when you're due back from an outing or home leave.",
        status:
          "When a live share ends on its own, when the hostel office decides your outing request, and news about your home leave.",
      }
    : {
        reminders: "Before and when you're due back from an outing.",
        status:
          "When a live share ends on its own, and when the hostel office decides your outing request.",
      };
}

/** Pending viewers we have not told the sharer about yet. */
export function newRequests<V extends { id: string; status: string }>(
  viewers: V[],
  alreadyNotified: readonly string[],
): V[] {
  const seen = new Set(alreadyNotified);
  return viewers.filter((v) => v.status === "pending" && !seen.has(v.id));
}

/**
 * The local follow-request alert, worded like the server's push (backend/app/api/codes.py). A
 * guest picks their own name, so it says they are a guest and that the emergency contact never
 * has to ask: a name can look like the contact's, the kind can't.
 */
export function followRequestNotice(viewer: { name: string; kind: "user" | "guest" }): {
  title: string;
  body: string;
} {
  if (viewer.kind === "guest") {
    return {
      title: `${viewer.name} (guest) wants to follow you`,
      body: "Joined with a code, no account. Your emergency contact never has to ask.",
    };
  }
  return {
    title: `${viewer.name} wants to follow you`,
    body: "A Lumiback student. Open Lumiback to approve or decline.",
  };
}

const ENDED: Record<string, string> = {
  expired: "Your sharing time ran out.",
  stopped_by_sharer: "Sharing was stopped from another device.",
  device_quiet: "Your phone stopped sending its location for 15 minutes.",
  tab_closed: "Sharing was stopped from the web.",
  returned: "You're back, so sharing with your emergency contact stopped.",
};

/**
 * Why a share ended, in words. Only shares that ended away from this phone reach here: stopping
 * in the app switches the location service off before telling the server.
 */
export function endedMessage(reason: string | null): string {
  return (reason ? ENDED[reason] : undefined) ?? "Your live share has ended.";
}

/**
 * Why the people following see no position: the server refuses this phone's fixes. "clock":
 * the phone's clock is ahead of the server's (it refuses times in the future).
 */
export function sendProblemNotice(problem: "clock" | "refused"): { title: string; body: string } {
  return problem === "clock"
    ? {
        title: "Your location isn't reaching Lumiback",
        body: "Your phone's clock is ahead. Turn on automatic date and time in Settings.",
      }
    : {
        title: "Your location isn't reaching Lumiback",
        body: "Lumiback can't accept this phone's location. Open the app to check your share.",
      };
}

/**
 * The server ended the sign-in while this phone was sharing, so the location service stopped:
 * a safe-return share going quiet mid-outing must not look like the student went silent.
 */
export const SIGNED_OUT_SHARING = {
  title: "Location sharing stopped",
  body: "You were signed out of Lumiback, so your location is no longer sent. Sign in again to share it.",
} as const;

/** Screens a tapped notification can open. "/live?view=follow": the push telling a follower
 * they were approved opens the Follow view, where the share they follow is listed.
 * "/profile/contacts": a share contact invite opens Share contacts, to accept or decline. */
export type NotificationRoute =
  | "/live"
  | "/live?view=follow"
  | "/today"
  | "/today/board"
  | "/history"
  | "/profile/contacts"
  | "/office/requests"
  | "/office/escalations"
  | "/office/out"
  | "/office/corrections"
  | "/office/leave"
  | `/office/student/${string}`;
const ROUTES: readonly string[] = [
  "/live",
  "/live?view=follow",
  "/today",
  "/today/board",
  "/history",
  "/profile/contacts",
  "/office/requests",
  "/office/escalations",
  "/office/out",
  "/office/corrections",
  "/office/leave",
] satisfies NotificationRoute[];

// "Ask the office to call me" opens that student's history: exactly one UUID, nothing after it,
// so a push can't steer the app anywhere else (the history screen checks the id again).
const STUDENT_ROUTE =
  /^\/office\/student\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * Where a tapped notification goes. A push without a known `url` opens Today rather than doing
 * nothing. The hostel office's pushes (new request, escalation, correction asked, a student
 * asking for a call) open its screens; the office screens themselves send a student who isn't
 * staff back to Today. A student's correction answered opens History, where the trip shows it.
 */
export function notificationRoute(data: unknown): NotificationRoute {
  const url = data && typeof data === "object" ? (data as { url?: unknown }).url : undefined;
  if (typeof url !== "string") return "/today";
  if (ROUTES.includes(url)) return url as NotificationRoute;
  const student = STUDENT_ROUTE.exec(url);
  return student?.[1] ? `/office/student/${student[1].toLowerCase()}` : "/today";
}

/**
 * "App updates": the developers' announcement of a new release. Its own Android channel, so
 * people can mute it in Android's settings; not one of the in-app switches below.
 */
export const APP_UPDATES_CHANNEL = "app-updates";

/** A tapped push announcing a release (data {"kind": "app-update"}, no url). */
export function isAppUpdate(data: unknown): boolean {
  return (
    data !== null && typeof data === "object" && (data as { kind?: unknown }).kind === "app-update"
  );
}

/**
 * The update announcement's buttons (wave 5): the push names this category (backend
 * UPDATE_CATEGORY, Expo `categoryId`), and the app registers it at start. Android drops ':'
 * and '-' in category ids, hence the underscore.
 */
export const APP_UPDATE_CATEGORY = "app_update";
export const APP_UPDATE_ACTIONS = [
  { identifier: "changelog", buttonTitle: "Changelog", options: { opensAppToForeground: true } },
  { identifier: "update", buttonTitle: "Update", options: { opensAppToForeground: true } },
] as const;

/** The update notice's tag (backend UPDATE_TAG): a newer notice replaces the one shown. */
export const APP_UPDATE_TAG = "lumiback-update";
// The announce form's limits (backend AnnouncementIn): a longer push isn't one we sent.
const UPDATE_TITLE_MAX = 50;
const UPDATE_BODY_MAX = 140;
const TAG = /^[A-Za-z0-9:_-]{1,64}$/;

/** The update notice the app draws itself, from a data-only push (see updateFromTask). */
export interface DrawnUpdate {
  identifier: string;
  title: string;
  body: string;
  /** The same tap data the visible push carries, so tapTarget routes both alike. */
  data: { kind?: string; url?: string };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clip(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  // By code point, so an emoji is never cut in half.
  return text ? Array.from(text).slice(0, max).join("") : null;
}

/**
 * A data-only update push (backend push.py `_data_only_fields`): the push itself shows
 * nothing; the app draws it.
 */
export function isDataOnlyUpdate(data: unknown): boolean {
  return isRecord(data) && data.lumiback === APP_UPDATE_CATEGORY;
}

/**
 * Any push the app draws itself (the update notice, the late check). Read by the notification
 * handler, which hides the push while the app is open, because the background task draws it
 * then too.
 */
export function isDataOnlyPush(data: unknown): boolean {
  return isDataOnlyUpdate(data) || (isRecord(data) && data.lumiback === LATE_CHECK_CATEGORY);
}

/**
 * The push's data, from what the background task was handed (update-task.ts). Expo hands it
 * as `data.dataString`, a JSON string (lead's spike, 2026-11-09). Null for a button tap (also
 * handed to the task), a push without data, or bad JSON.
 */
function sentFromTask(taskData: unknown): Record<string, unknown> | null {
  const payload = isRecord(taskData) ? taskData.data : undefined;
  const raw = isRecord(payload) ? payload.dataString : undefined;
  if (typeof raw !== "string") return null;
  try {
    const sent: unknown = JSON.parse(raw);
    return isRecord(sent) ? sent : null;
  } catch {
    return null;
  }
}

/**
 * What the background task should draw for what it was handed (update-task.ts). Null for
 * anything else: a button tap, another app's or an older push, bad JSON, or a notice without
 * a title and a body. The task then draws nothing.
 */
export function updateFromTask(taskData: unknown): DrawnUpdate | null {
  const sent = sentFromTask(taskData);
  if (!sent || !isDataOnlyUpdate(sent)) return null;
  const title = clip(sent.title, UPDATE_TITLE_MAX);
  const body = clip(sent.body, UPDATE_BODY_MAX);
  if (!title || !body) return null;
  const data: DrawnUpdate["data"] = {};
  if (typeof sent.kind === "string") data.kind = sent.kind;
  if (typeof sent.url === "string") data.url = sent.url;
  const tag = typeof sent.tag === "string" && TAG.test(sent.tag) ? sent.tag : APP_UPDATE_TAG;
  return { identifier: tag, title, body, data };
}

/** A tap on the notification itself (expo-notifications DEFAULT_ACTION_IDENTIFIER). */
export const DEFAULT_TAP = "expo.modules.notifications.actions.DEFAULT";

export type TapTarget =
  { to: "update" } | { to: "whats-new" } | { to: "route"; route: NotificationRoute };

/**
 * Where a tapped notification (or one of its buttons) goes, by kind: an update announcement
 * checks for the update (a plain tap or Update) or opens What's new (Changelog); anything else
 * opens its own screen.
 */
export function tapTarget(data: unknown, action: string): TapTarget {
  if (isAppUpdate(data)) return action === "changelog" ? { to: "whats-new" } : { to: "update" };
  return { to: "route", route: notificationRoute(data) };
}

/** Where a board post's push opens (backend send_board_post's url). */
export const BOARD_ROUTE = "/today/board" satisfies NotificationRoute;

/** The hostel board's posts (backend push.BOARD_CHANNEL). Server push only. */
export const BOARD_CHANNEL = "hostel-board";

/**
 * "Safety alerts" (backend push.SAFETY_CHANNEL): the late check, escalations, Help and call
 * requests, recalls. Apart from "Return reminders", so turning reminders off in Android's
 * settings never silences them; no in-app switch mutes it either.
 */
export const SAFETY_CHANNEL = "safety-alerts";

/**
 * The late check's buttons (backend push.LATE_CHECK). Both open the app: from a locked screen
 * Android asks for the unlock first, so whoever answers for the student has unlocked their
 * phone (owner, 2026-12-25 for I'm safe; 2026-12-31 for On my way, after audit run-25 found a
 * background answer could be sent from a locked phone). The app then sends the answer
 * (notify.ts openResponse), never the background task. Android drops ':' and '-' in category
 * ids, hence the underscore; the action ids are the late-reply API's own answers.
 */
export const LATE_CHECK_CATEGORY = "late_check";
export const LATE_CHECK_ACTIONS = [
  { identifier: "on_my_way", buttonTitle: "On my way", options: { opensAppToForeground: true } },
  { identifier: "safe", buttonTitle: "I'm safe", options: { opensAppToForeground: true } },
] as const;
export type LateReply = (typeof LATE_CHECK_ACTIONS)[number]["identifier"];
const LATE_REPLIES: readonly string[] = LATE_CHECK_ACTIONS.map((a) => a.identifier);

/**
 * Whether a button press on this phone went through the unlock, so the app may answer it as
 * pressed. expo-notifications 57.0.26 gives a button that opens the app an activity
 * PendingIntent (which Android puts behind the keyguard) only on API 31 and up; below that the
 * press reaches a broadcast receiver that starts the app without an unlock. There the app opens
 * Today and the person answers on screen.
 */
export function pressAnswers(os: string, version: string | number): boolean {
  return os === "android" && Number(version) >= 31;
}

// The late check's tag (backend alerts.late_alerts): "late:" and the outing's id, nothing else.
const LATE_TAG = /^late:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
// The server's late check is shorter: a longer push isn't one it sent.
const LATE_TITLE_MAX = 60;
const LATE_BODY_MAX = 200;

/** The late check the app draws itself, from a data-only push (see lateCheckFromTask). */
export interface DrawnLateCheck {
  identifier: string;
  title: string;
  body: string;
  data: { url: "/today" };
}

/**
 * The late check to draw for what the background task was handed, or null for anything else
 * (an update, a button press, bad JSON, no title or body, a tag that doesn't name an outing).
 * Its tag stays its identifier: a repeat replaces it, and its buttons read the outing from it.
 */
export function lateCheckFromTask(taskData: unknown): DrawnLateCheck | null {
  const sent = sentFromTask(taskData);
  if (!sent || sent.lumiback !== LATE_CHECK_CATEGORY) return null;
  if (typeof sent.tag !== "string" || !LATE_TAG.test(sent.tag)) return null;
  const title = clip(sent.title, LATE_TITLE_MAX);
  const body = clip(sent.body, LATE_BODY_MAX);
  if (!title || !body) return null;
  return { identifier: sent.tag, title, body, data: { url: "/today" } };
}

/** A late check's button press: the answer, and the outing its alert was for. */
export interface LateAnswer {
  identifier: string;
  reply: LateReply;
  outingId: string;
}

/** The answer a button press gives, or null: a plain tap, another notice's button. */
export function lateAnswer(action: unknown, identifier: unknown): LateAnswer | null {
  if (typeof action !== "string" || !LATE_REPLIES.includes(action)) return null;
  const outing = typeof identifier === "string" ? LATE_TAG.exec(identifier)?.[1] : undefined;
  if (!outing) return null;
  return {
    identifier: identifier as string,
    reply: action as LateReply,
    outingId: outing.toLowerCase(),
  };
}

/**
 * A button press handed to the background task (the app wasn't open): Expo hands it as
 * `{actionIdentifier, notification: {request: {identifier}}}` (expo-notifications 57.0.26
 * NotificationSerializer.toBundle(NotificationResponse)).
 */
export function lateAnswerFromTask(taskData: unknown): LateAnswer | null {
  if (!isRecord(taskData)) return null;
  const notification = taskData.notification;
  const request = isRecord(notification) ? notification.request : undefined;
  return lateAnswer(taskData.actionIdentifier, isRecord(request) ? request.identifier : undefined);
}

/**
 * What the notice says once the answer was tried (`status`: null when it was sent, else the
 * API's status, 0 offline). "sent" and "moot" replace the alert quietly; "retry" keeps it, with
 * its buttons; "open": signed out on this phone, so only the app can answer.
 */
export function lateAnswerOutcome(
  reply: LateReply,
  status: number | null,
): { kind: "sent" | "moot" | "retry" | "open"; title: string; body: string } {
  if (status === null) {
    return {
      kind: "sent",
      title: "Answer sent",
      body:
        reply === "safe"
          ? "The hostel office knows you're safe."
          : "The hostel office knows you're on your way.",
    };
  }
  if (status === 404 || status === 409) {
    // Back already (404), the alert was for an earlier trip (409), or the student moved their
    // return time later after it arrived (409 "You're not late yet."): one sentence for all.
    return {
      kind: "moot",
      title: "No answer needed",
      body: "Your trip has ended or its return time has changed. Open Lumiback to check.",
    };
  }
  if (status === 401) {
    return {
      kind: "open",
      title: "Your answer wasn't sent",
      body: "Open Lumiback and sign in to tell the hostel office you're OK.",
    };
  }
  // No answer at all (0) is the connection; an error the server answered with isn't.
  return {
    kind: "retry",
    title: "Your answer wasn't sent",
    body:
      status === 0
        ? "Lumiback couldn't be reached. Try again, or tap to answer in the app."
        : "Lumiback couldn't take your answer just now. Try again, or tap to answer in the app.",
  };
}

/** Why notifications can't reach someone who is out (Today's warning card), or null. */
export type NotificationProblem = "ask" | "blocked" | "safety-off" | null;

/**
 * "ask": notifications are off and Android can still ask; "blocked": off, and only Android's
 * settings can turn them on; "safety-off": allowed, but the Safety alerts channel is off.
 *
 * `status` decides, not `granted`: on Android 13+ the permission can stay granted while the
 * app's notifications are switched off in Android's settings, and expo-notifications 57.0.26
 * then says status "denied" with granted still true. Asking again shows no prompt then (the
 * permission is held), so only Android's settings can help.
 */
export function notificationProblem(
  permission: { granted: boolean; canAskAgain: boolean; status: string },
  safetyOff: boolean,
): NotificationProblem {
  if (permission.status !== "granted") {
    return !permission.granted && permission.canAskAgain ? "ask" : "blocked";
  }
  return safetyOff ? "safety-off" : null;
}

/**
 * The warning card for a problem: what can't reach them, and the action that fixes it. Staff
 * never get a late check: on their phones Safety alerts bring escalations, Help and call
 * requests.
 */
export function problemNotice(
  problem: Exclude<NotificationProblem, null>,
  staff: boolean,
): {
  title: string;
  body: string;
  action: string;
} {
  if (problem === "safety-off") {
    return {
      title: "Safety alerts are off",
      body: staff
        ? "Android is hiding Lumiback's safety alerts, so escalations, Help and call requests from students can't reach you."
        : "Android is hiding Lumiback's safety alerts, so the \"are you OK?\" check can't reach you if you're late.",
      action: "Open Android settings",
    };
  }
  return {
    title: "Notifications are off",
    body: staff
      ? "You won't get escalations, Help or call requests from students."
      : "You won't get return reminders or the \"are you OK?\" check if you're late. With no answer, the hostel office may call you or your emergency contact.",
    action: problem === "ask" ? "Allow notifications" : "Open Android settings",
  };
}

/**
 * A server older than this app refused fields it doesn't know yet, and nothing else: a 422
 * whose validation list (ApiError.issues) is all extra_forbidden. The OTA can reach phones
 * before the API it needs is deployed: the caller then sends what the earlier app sent. Any
 * other refusal is final (sending the earlier body would be refused again).
 */
export function refusedNewFields(error: unknown): boolean {
  if (!isRecord(error) || error.status !== 422 || !Array.isArray(error.issues)) return false;
  const issues: unknown[] = error.issues;
  return issues.length > 0 && issues.every((i) => isRecord(i) && i.type === "extra_forbidden");
}

/** Server push channels (match the Android channels and backend PushMessage.channel). */
export type PushChannel =
  "follow-requests" | "return-reminders" | "share-status" | typeof BOARD_CHANNEL;

/** Channels the student switched off, sent with the push token so the server skips them. */
export function mutedChannels(prefs: {
  followRequests: boolean;
  returnReminders: boolean;
  shareStatus: boolean;
  hostelBoard: boolean;
}): PushChannel[] {
  const muted: PushChannel[] = [];
  if (!prefs.followRequests) muted.push("follow-requests");
  if (!prefs.returnReminders) muted.push("return-reminders");
  if (!prefs.shareStatus) muted.push("share-status");
  if (!prefs.hostelBoard) muted.push(BOARD_CHANNEL);
  return muted;
}
