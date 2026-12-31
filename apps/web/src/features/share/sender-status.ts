/**
 * What the sharer's own screen says about the share it is sending. Pure (no React), so it runs
 * under `node --test`.
 */

/** Matches the viewer (LiveView) and the backend: no update for a minute reads as paused. */
export const STALE_MS = 60_000;

/**
 * - `elsewhere`: a share runs, but this tab is not the one sending it.
 * - `no-location`: the browser can't give a position (blocked, no GPS, timed out).
 * - `stalled`: positions are found but are not reaching the server.
 * - `finding`: waiting for the first accepted position.
 * - `live`: the server accepted a position within the last minute.
 */
export type SenderState = "elsewhere" | "no-location" | "stalled" | "finding" | "live";

export function senderState(input: {
  sendingHere: boolean;
  /** Why the browser can't give a position, or null. */
  problem: string | null;
  /** When the server last accepted a fix (ms), or null. */
  sentAt: number | null;
  /** The last upload attempt failed. */
  sendFailed: boolean;
  /** useNow(): 0 until the first client tick. */
  now: number;
}): SenderState {
  if (!input.sendingHere) return "elsewhere";
  if (input.problem) return "no-location";
  if (input.sentAt === null) return input.sendFailed ? "stalled" : "finding";
  // The age rule is the viewer's own, so both screens say "Paused" in the same minute. It also
  // covers uploads that are not being attempted at all (a tab that was hidden and just came back).
  if (input.now > 0 && input.now - input.sentAt > STALE_MS) return "stalled";
  return "live";
}

/** Whether the share reads as working: the status dot and the map dot are lit. */
export function isSending(state: SenderState): boolean {
  return state === "live" || state === "finding";
}
