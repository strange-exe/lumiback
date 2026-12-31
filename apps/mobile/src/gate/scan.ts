/**
 * Gate scanning, as pure functions (no Expo imports) so they are unit-tested.
 * The scan screen turns these into camera, location and API calls.
 */
import { safeReturnNotice, type OutingShareStart } from "@/lib/safe-return";
import { formatMinutes } from "@/lib/time";

/** Same shape the API accepts (backend/app/security/gate_codes.py): a /g/ URL or the bare triple. */
const GATE_QR =
  /(?:^|\/g\/)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(\d{1,12})\.([0-9A-Z]{10})(?:$|[?#])/i;

/** The scanned text if it's a Lumiback gate code, else null (a menu, a Wi-Fi code, ...). */
export function gateCode(scanned: string): string | null {
  const text = scanned.trim();
  return GATE_QR.test(text) ? text : null;
}

/** A code names the 20-second window it was shown in (WINDOW_SECONDS in gate_codes.py). */
const WINDOW_MS = 20_000;

/**
 * How long after its window a linked code is still offered for confirming. The server takes a
 * code for about a minute (ACCEPT_WINDOWS); the rest is room for a phone clock that runs fast,
 * so a code the server would still take is never turned away here.
 */
export const LINK_KEPT_MS = 5 * 60_000;

/**
 * A gate code whose time is long past: a link opened again from the camera's history, a
 * browser tab or a message. The server would refuse it, after a location check for nothing.
 */
export function linkRanOut(qr: string, now: number): boolean {
  const window = Number(GATE_QR.exec(qr.trim())?.[2]);
  return Number.isFinite(window) && now - (window + 1) * WINDOW_MS > LINK_KEPT_MS;
}

/**
 * Where the scan screen starts. A code from the camera is the student's own action; a code that
 * arrived with the screen (lumiback://scan?qr=..., a gate link) could have been opened by any
 * link or app, so it waits on a confirm step and nothing is checked or sent until they tap. One
 * that ran out long ago skips that step: Scan again opens the camera on the code showing now.
 */
export function startPhase(
  linked: string | undefined,
  now: number = Date.now(),
):
  | { kind: "camera" }
  | { kind: "confirm"; qr: string }
  | { kind: "refused"; message: string; retry: boolean; fallback: boolean } {
  if (!linked) return { kind: "camera" };
  const qr = gateCode(linked);
  if (qr && linkRanOut(qr, now)) {
    return {
      kind: "refused",
      message: "That gate code has run out. Scan the gate screen again.",
      retry: true,
      fallback: true,
    };
  }
  if (qr) return { kind: "confirm", qr };
  return {
    kind: "refused",
    message: "That link isn't a Lumiback gate code.",
    retry: true,
    fallback: true,
  };
}

/**
 * expo-router reuses an open scan screen for a new lumiback://scan?qr=... and only replaces its
 * params. What to show then: the new code waits on its own confirm step (or is refused), and
 * safe return is off, because a code from a link never asks for it. Null means keep the current
 * phase: the same code, a cleared one (Scan again does that), or a check already in flight,
 * whose result the student must still see.
 */
export function phaseForNewLink(
  previous: string | undefined,
  next: string | undefined,
  shown: "camera" | "confirm" | "checking" | "refused" | "done" | "stale" | "leave",
  now: number = Date.now(),
): { phase: ReturnType<typeof startPhase>; safeReturn: false } | null {
  if (!next || next === previous || shown === "checking") return null;
  return { phase: startPhase(next, now), safeReturn: false };
}

/**
 * The confirm step's words. The gate's name is only known after the server checks the code, so
 * they name the direction instead: out on a trip taps in, otherwise out; neutral until known.
 */
export function confirmCopy(out: boolean | null): {
  title: string;
  detail: string;
  action: string;
} {
  const detail =
    "This gate code came from a link, not your camera. Lumiback checks your location once, then the gate.";
  if (out === true) return { title: "Tap back in at this gate?", detail, action: "Tap in" };
  if (out === false) return { title: "Tap out at this gate?", detail, action: "Tap out" };
  return { title: "Check in or out at this gate?", detail, action: "Continue" };
}

/**
 * Shown when Android refused a tap on the confirm button because another app was drawing over
 * Lumiback (a chat bubble, screen filter or a hidden overlay trying to steer the tap).
 */
export const blockedTapCopy =
  "That tap didn't count: another app is showing something over Lumiback. Close any bubbles, screen filters or overlays, then tap again.";

export interface Fix {
  lat: number;
  lng: number;
  accuracy_m: number;
  mocked: boolean;
}

/**
 * The location sent with a scan. A missing accuracy is treated as unknown-and-poor, so the server
 * asks the student to try again rather than trusting a fix it can't judge.
 */
export function toFix(location: {
  coords: { latitude: number; longitude: number; accuracy: number | null };
  mocked?: boolean;
}): Fix {
  return {
    lat: location.coords.latitude,
    lng: location.coords.longitude,
    accuracy_m: location.coords.accuracy ?? 9_999,
    mocked: location.mocked ?? false,
  };
}

/** The answer to "your outing from an earlier day was never closed". */
export type ScanIntent = "in" | "out";

/** The answer to "home leave or short trip?", asked on a tap-out during an approved leave's
 * days: start the leave, or go on an ordinary outing (the leave stays booked). */
export type ScanPurpose = "leave" | "trip";

/**
 * The POST /gates/scan body. `ask_if_stale` and `ask_if_leave` tell the server this app can
 * answer its two questions: it then replies 409 with `{code: "stale_outing", ...}` or
 * `{code: "leave_or_trip", ...}` instead of a sentence for older apps. `intent` and `purpose`
 * are the answers, sent with the same scan; both can be needed (the stale question comes first,
 * then, going out, the leave one).
 */
export function scanBody(
  qr: string,
  fix: Fix,
  safeReturn: boolean,
  intent: ScanIntent | null = null,
  purpose: ScanPurpose | null = null,
): Fix & {
  qr: string;
  safe_return: boolean;
  ask_if_stale: true;
  ask_if_leave: true;
  intent?: ScanIntent;
  purpose?: ScanPurpose;
} {
  return {
    qr,
    ...fix,
    safe_return: safeReturn,
    ask_if_stale: true,
    ask_if_leave: true,
    ...(intent ? { intent } : {}),
    ...(purpose ? { purpose } : {}),
  };
}

type ScanError = {
  status: number;
  problem: { code: string; message: string; [key: string]: unknown } | null;
};

/** The stale-outing question, when that's what a refusal is; else null. */
export function staleOuting(error: ScanError): { message: string; leftAt: string | null } | null {
  if (error.status !== 409 || error.problem?.code !== "stale_outing") return null;
  const leftAt = error.problem.left_at;
  return { message: error.problem.message, leftAt: typeof leftAt === "string" ? leftAt : null };
}

/** The question a refusal asks, if it is one: the stale outing, or home leave or short trip. */
export function scanQuestion(
  error: ScanError,
):
  | { kind: "stale"; message: string; leftAt: string | null }
  | { kind: "leave"; message: string; endDay: string | null }
  | null {
  const stale = staleOuting(error);
  if (stale) return { kind: "stale", ...stale };
  if (error.status !== 409 || error.problem?.code !== "leave_or_trip") return null;
  const leave = error.problem.leave;
  const endDay =
    leave &&
    typeof leave === "object" &&
    typeof (leave as { end_day?: unknown }).end_day === "string"
      ? (leave as { end_day: string }).end_day
      : null;
  return { kind: "leave", message: error.problem.message, endDay };
}

/** The gate code ran out while the student chose: scan again (the answer goes with it). */
export function rescanMessage(answer: ScanIntent | ScanPurpose): string {
  const to = {
    in: "tap in",
    out: "go out",
    leave: "start your home leave",
    trip: "go on your trip",
  }[answer];
  return `The gate code changed while you chose. Scan the gate screen again to ${to}.`;
}

/** The rescan prompt: the only refusal whose Scan again sends the student's answers along. */
export function rescanPrompt(answer: ScanIntent | ScanPurpose): Refusal {
  return {
    kind: "refused",
    message: rescanMessage(answer),
    retry: true,
    fallback: false,
    carry: true,
  };
}

/**
 * Whether the stale and leave answers go with the next scan from this phase: only from the
 * rescan prompt. After any other refusal, a new link, or a finished scan they are dropped and
 * asked again, so an old answer can never start a leave or end a trip the student didn't
 * choose for this scan.
 */
export function answersCarry(phase: { kind: string; carry?: boolean }): boolean {
  return phase.kind === "refused" && phase.carry === true;
}

/**
 * What the scan screen does with the kept answers at each event: a scan that went through, a
 * refusal, no location, or a new link drop them; Scan again keeps them only from the rescan
 * prompt (answersCarry, where `shown` is the phase it was pressed on).
 */
export function answersAfter(
  event: "scanned" | "refused" | "noFix" | "newLink" | "scanAgain",
  shown: { kind: string; carry?: boolean },
): "keep" | "drop" {
  return event === "scanAgain" && answersCarry(shown) ? "keep" : "drop";
}

/** The done panel's words: a trip or a home leave, out or back in. `stamp` shows a day with the
 * time (a leave is due back on another day); `time` only the time. */
export function doneCopy(
  result: {
    direction: "out" | "in";
    gate: string;
    outing: {
      expected_return_at: string;
      late_minutes: number;
      home_leave?: { end_day: string } | null;
    };
  },
  fmt: { time: (iso: string) => string; stamp: (iso: string) => string },
): { title: string; detail: string } {
  const { gate, outing } = result;
  const leave = Boolean(outing.home_leave);
  if (result.direction === "out") {
    return leave
      ? {
          title: "Home leave started",
          detail: `Tapped out at ${gate}. Back by ${fmt.stamp(outing.expected_return_at)}.`,
        }
      : {
          title: "You're out",
          detail: `Tapped out at ${gate}. Back by ${fmt.time(outing.expected_return_at)}.`,
        };
  }
  const tapped =
    outing.late_minutes > 0
      ? `Tapped in at ${gate}, ${formatMinutes(outing.late_minutes)} late. This is recorded as late.`
      : `Tapped in at ${gate}.`;
  if (leave) return { title: "Welcome back", detail: `${tapped} Your leave is closed.` };
  return {
    title: "Welcome back",
    detail: outing.late_minutes > 0 ? tapped : `${tapped} Your trip is closed.`,
  };
}

/**
 * What to say about safe return after a tap-out, if anything. The tick is made on Today, before
 * the gate asks "home leave or short trip?", so it can arrive with a leave: that gets its own
 * sentence, never the email-limit one.
 */
export function checkoutNotice(
  safeReturn: boolean,
  outing: { safe_return_session_id?: string | null; home_leave?: unknown },
  started: OutingShareStart | null,
): string | null {
  return safeReturnNotice(
    safeReturn,
    outing.safe_return_session_id,
    started,
    Boolean(outing.home_leave),
  );
}

/**
 * A gate code is good for at least 40 s after it's read (the current 20 s window and the two
 * before it). An answer within this long resends the same scan; a slower one asks for a fresh
 * scan (the answer is kept and sent with it), rather than sending a code that has run out.
 */
export const STALE_RESEND_MS = 30_000;

export function afterStaleAnswer(readAt: number, now: number): "resend" | "rescan" {
  return now - readAt <= STALE_RESEND_MS ? "resend" : "rescan";
}

/** What the screen shows when the API says no. */
export interface Refusal {
  kind: "refused";
  message: string;
  retry: boolean;
  /**
   * Offer "Can't scan?" (log the trip, or tap I'm back) instead. Only for problems with the
   * scanning itself (connection, server error); never when the server judged the scan, because
   * its reasons include the outing rules, which logging the trip can't get around.
   */
  fallback: boolean;
  /** Set only by rescanPrompt: the answers given go with the next scan (answersCarry). */
  carry?: boolean;
}

/** Map an API failure (status + detail) to what the student sees and whether scanning again helps. */
export function refusal(status: number, detail: string): Refusal {
  // 409: already in or out. 403: not allowed at all, e.g. "Read-only while viewing as another
  // role" (a developer viewing as a student): scanning again can't change either.
  if (status === 409 || status === 403) {
    return { kind: "refused", message: detail, retry: false, fallback: false };
  }
  if (status === 0) {
    return {
      kind: "refused",
      message: "Can't reach Lumiback. Check your connection and scan again.",
      retry: true,
      fallback: true,
    };
  }
  if (status >= 500) return { kind: "refused", message: detail, retry: true, fallback: true };
  // 422: bad or old code, gate off, too far, weak or mock GPS, or the outing rules (outside the
  // hours, no approved request). The server's wording explains which; it sends no code to tell
  // them apart, so none of them offers the fallback.
  return { kind: "refused", message: detail, retry: true, fallback: false };
}
