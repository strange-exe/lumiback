import * as SecureStore from "expo-secure-store";

import { API_URL } from "@/lib/config";
import { noteAnswer, REFRESH_DEADLINE_MS, withDeadline } from "@/lib/deadline";
import type { TokenPair } from "@/lib/types";

/**
 * Tokens. The refresh token lives in the Android Keystore (expo-secure-store); the short-lived
 * access token only in memory. No biometric gate on the stored token: the background location
 * task must be able to read it with the screen locked.
 */
const REFRESH_KEY = "lumiback.refresh";
const EARLY_MS = 60_000; // refresh a minute before the access token expires

let access: { token: string; expiresAt: number } | null = null;
let inFlight: Promise<string | null> | null = null;
// Which sign-in the stored session is: bumped by a sign-in (storeTokens) and by clearTokens,
// never by a refresh, which only rotates the same session. Work begun under one session must
// not overwrite or sign out the next (another student may have signed in, see auth.tsx signIn).
let generation = 0;

/** The current session's generation, for a request to check it is still the one it began in. */
export function sessionGeneration(): number {
  return generation;
}
/**
 * Why the session ended: "user" when the student signed out (or deleted the account) here,
 * "refused" when the server would no longer accept it (password changed, signed out from
 * another device, account turned off, or the sign-in expired). The app can't tell which of
 * those it was; it only says the student didn't choose it.
 */
export type SignOutReason = "user" | "refused";

const signedOutListeners = new Set<(reason: SignOutReason) => void>();

export function onSignedOut(listener: (reason: SignOutReason) => void): () => void {
  signedOutListeners.add(listener);
  return () => signedOutListeners.delete(listener);
}

/**
 * Remembers a refusal until the next sign-in, so the sign-in screen can say why even when the
 * location service got it with no screen open. Holds only the word "refused".
 */
const REFUSED_KEY = "lumiback.signedOutByServer";

/** Whether the server ended the last session (and nobody has signed in since). */
export async function signedOutByServer(): Promise<boolean> {
  return (await SecureStore.getItemAsync(REFUSED_KEY).catch(() => null)) === "refused";
}

/** A new sign-in: from here on, work begun under the previous session is dropped. */
export async function storeTokens(tokens: TokenPair): Promise<void> {
  generation += 1;
  inFlight = null; // the old session's refresh, if any, must not be shared with this one
  await save(tokens);
  await SecureStore.deleteItemAsync(REFUSED_KEY).catch(() => undefined);
}

async function save(tokens: TokenPair): Promise<void> {
  access = {
    token: tokens.access_token,
    expiresAt: Date.now() + tokens.expires_in * 1000 - EARLY_MS,
  };
  await SecureStore.setItemAsync(REFRESH_KEY, tokens.refresh_token);
}

export async function clearTokens(reason: SignOutReason): Promise<void> {
  generation += 1;
  inFlight = null;
  access = null;
  await SecureStore.deleteItemAsync(REFRESH_KEY);
  // Best effort: failing to remember why must never keep the student signed in.
  await (
    reason === "refused"
      ? SecureStore.setItemAsync(REFUSED_KEY, "refused")
      : SecureStore.deleteItemAsync(REFUSED_KEY)
  ).catch(() => undefined);
  signedOutListeners.forEach((listener) => listener(reason));
}

export async function storedRefreshToken(): Promise<string | null> {
  return SecureStore.getItemAsync(REFRESH_KEY);
}

/**
 * The server couldn't be asked (offline, or it's down for a moment). Not the same as being signed
 * out: the refresh token is kept, and callers treat this like any other network failure.
 */
export class SessionUnavailable extends Error {
  constructor() {
    super("Couldn't reach Lumiback to renew the sign-in.");
  }
}

/** A valid access token, refreshing if needed; null when signed out. Throws SessionUnavailable. */
export async function accessToken(): Promise<string | null> {
  if (access && access.expiresAt > Date.now()) return access.token;
  return refresh();
}

/**
 * The access token in memory if it is still valid, else null. Never refreshes: for the error
 * reporter, which must not touch the session (a refresh that fails could sign the student out).
 */
export function currentAccessToken(): string | null {
  return access && access.expiresAt > Date.now() ? access.token : null;
}

/**
 * Exactly one refresh at a time. The backend rotates refresh tokens and treats a reused one as
 * theft (it revokes the whole login), so two screens refreshing at once must share one request.
 * Resolves to null only when the backend refused the token (or there is none); offline or server
 * trouble rejects with SessionUnavailable, keeping the token for the next try.
 */
export function refresh(): Promise<string | null> {
  if (inFlight) return inFlight;
  const started = generation;
  // Superseded: a sign-in or sign-out replaced the session this refresh was renewing. Its
  // callers began under that session, so they get null ("sign in again") and nothing is
  // stored or cleared: the new session is left alone and never handed to old work.
  const superseded = (): boolean => generation !== started;
  const run: Promise<string | null> = (async () => {
    try {
      const token = await storedRefreshToken();
      if (!token || superseded()) return null;
      let response: Response;
      try {
        // A deadline, or a stalled connection would hold this shared refresh, and with it
        // every request, until the next sign-in. A long one (REFRESH_DEADLINE_MS): a rotation
        // the server made but whose answer was cut makes the next refresh send the old token,
        // which ends the sign-in. Only a plainly dead connection gets there.
        response = await withDeadline(REFRESH_DEADLINE_MS, (signal) =>
          fetch(`${API_URL}/auth/refresh`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({ refresh_token: token }),
            signal,
          }),
        );
        noteAnswer();
      } catch {
        // Offline or no answer in time: keep everything, the next call retries.
        throw new SessionUnavailable();
      }
      if (superseded()) return null;
      if (response.status === 401) {
        await clearTokens("refused"); // revoked, expired, or reused: sign in again
        return null;
      }
      // Server trouble (5xx, rate limited): keep the refresh token, try again later.
      if (!response.ok) throw new SessionUnavailable();
      const tokens = (await response.json()) as TokenPair;
      if (superseded()) return null;
      await save(tokens); // the same session, rotated: not a new generation
      return tokens.access_token;
    } finally {
      // Once superseded, storeTokens/clearTokens already let go of this refresh, and a newer
      // session's refresh may be the one in flight now: leave it.
      if (!superseded()) inFlight = null;
    }
  })();
  inFlight = run;
  return run;
}
