/**
 * How long a request to the API may take before the app gives up on it. React Native's HTTP
 * client sets no timeouts of its own, so without a deadline one stalled connection (a dead
 * hostel Wi-Fi, a lift) leaves a screen, the shared token refresh, or the location service
 * waiting forever.
 *
 * The free server sleeps after 15 quiet minutes and takes about a minute to start again
 * (https://render.com/docs/free). So the deadline is short while the server has answered
 * recently, and long enough for a cold start otherwise: a sleeping server is slow, not gone.
 */

/** The server answered within AWAKE_FOR_MS: a working connection gets an answer well before. */
export const AWAKE_DEADLINE_MS = 20_000;
/** It may be asleep: a cold start takes about a minute. */
export const WAKING_DEADLINE_MS = 75_000;
/** How long after an answer the server counts as awake; it sleeps after 15 quiet minutes. */
export const AWAKE_FOR_MS = 10 * 60_000;
/**
 * The token refresh's own deadline, awake or waking. The server rotates the refresh token
 * before it answers and treats the old one sent again as theft (it ends the whole sign-in, and
 * with it a safe-return share). Cutting an answer that is only slow makes the next refresh send
 * the old one, so the refresh gives up only on a connection that is plainly dead: two minutes
 * is well past a cold start or a wait behind another request. Can drop to requestDeadline()
 * once the server lets a just-retired token be retried for a short while.
 */
export const REFRESH_DEADLINE_MS = 120_000;

let lastAnswer: number | null = null;

/** The server answered (any status): it is awake for a while. */
export function noteAnswer(now: number = Date.now()): void {
  lastAnswer = now;
}

/** The deadline for a request starting now. */
export function requestDeadline(now: number = Date.now()): number {
  // A clock moved backwards reads as "not known to be awake": the long deadline is the safe one.
  const awake = lastAnswer !== null && now >= lastAnswer && now - lastAnswer < AWAKE_FOR_MS;
  return awake ? AWAKE_DEADLINE_MS : WAKING_DEADLINE_MS;
}

/** The deadline passed before the work settled. */
export class DeadlinePassed extends Error {
  constructor(ms: number) {
    super(`No answer within ${ms} ms`);
    this.name = "DeadlinePassed";
  }
}

/**
 * Runs `work` with an abort signal that fires after `ms`, and rejects with DeadlinePassed then
 * even if the work ignores its signal. The timer is always cleared.
 */
export async function withDeadline<T>(
  ms: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new DeadlinePassed(ms));
    }, ms);
  });
  try {
    return await Promise.race([work(controller.signal), expired]);
  } finally {
    clearTimeout(timer);
  }
}
