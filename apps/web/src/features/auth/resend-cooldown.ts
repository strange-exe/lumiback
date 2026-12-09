/**
 * A short wait between "send a new code/link" presses, so a second tap doesn't use up the
 * server's few emails per address (3 per 15 minutes). Pure, so it runs under `node --test`.
 */

export const RESEND_COOLDOWN_S = 30;

/** Whole seconds left before another send (0: go ahead), from the last send's time (ms). */
export function secondsLeft(
  sentAt: number | null,
  now: number,
  length: number = RESEND_COOLDOWN_S,
): number {
  if (sentAt === null) return 0;
  const left = Math.ceil((sentAt + length * 1000 - now) / 1000);
  return Math.min(length, Math.max(0, left));
}

/** The wait in plain words ("" when there is none). */
export function cooldownText(left: number): string {
  if (left <= 0) return "";
  return `You can ask again in ${left} ${left === 1 ? "second" : "seconds"}.`;
}
