/**
 * The body of POST /auth/verify-email from the verify form. Pure (no Next.js imports) so it
 * runs under `node --test`.
 *
 * The password chosen at sign-up goes with the code: the account is created only with the
 * password the person entering the code knows (audit run-17: someone else could register the
 * address again with their own password, and the student's code then created the account with
 * it). It is sent exactly as typed, never trimmed: register sends it raw, so a trimmed copy
 * would not match.
 */

import { ApiError } from "../../lib/api-error.ts";

/**
 * The verify form's buttons share one action, told apart by this field: with two actions in
 * one form, a page without scripts got the resend's answer filed under the other and never
 * showed it (React keeps one $ACTION_KEY per submitted form).
 */
export const INTENT = "intent";
export const RESEND = "resend";
export const VERIFY = "verify";

export interface VerifyBody {
  email: string;
  code: string;
  password: string;
}

export const CODE_NEEDED = "Enter the 6-digit code from your email.";
export const PASSWORD_NEEDED = "Enter the password you chose when you signed up.";

/** The API's answers that mean this sign-up can't be finished: start it again. */
export const SIGN_UP_AGAIN_CODES: ReadonlySet<string> = new Set([
  "signup_restart",
  "signup_password_mismatch",
]);

/**
 * The password kept from the sign-up form went with the code and no longer matches: the address
 * was signed up again with another one meanwhile. That step shows no password field, so the
 * API's "Check it" can't apply there.
 */
export const CHANGED_SINCE =
  "This email was signed up again with a different password after you signed up here. Sign up " +
  "again to get a new code.";

/** The verify form's error, worded for whether it sent a kept password or a typed one. */
export function verifyErrorText(
  error: string | null,
  code: string | null | undefined,
  keptPassword: boolean,
): string | null {
  return keptPassword && code === "signup_password_mismatch" ? CHANGED_SINCE : error;
}

/**
 * Once the code is right, sign in with the same email and password (as the app does), so the
 * student lands on Today instead of typing the password again. Any refusal from the API (a busy
 * free-tier server, a rate limit) gives null: the email is verified anyway, so the page says so
 * and offers sign-in. Anything else is a bug and is thrown.
 */
export async function signInAfterVerify<T>(login: () => Promise<T>): Promise<T | null> {
  try {
    return await login();
  } catch (error) {
    if (error instanceof ApiError) return null;
    throw error;
  }
}

function text(form: FormData, key: string): string {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
}

export function verifyRequest(form: FormData): { body: VerifyBody } | { error: string } {
  const email = text(form, "email").toLowerCase();
  const code = text(form, "code").replace(/\s/g, "");
  if (!/^\d{6}$/.test(code)) return { error: CODE_NEEDED };
  const password = form.get("password");
  if (typeof password !== "string" || !password) return { error: PASSWORD_NEEDED };
  return { body: { email, code, password } };
}
