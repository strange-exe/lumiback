/**
 * What the code screen shows when the server refuses to finish a sign-up (audit run-17: the
 * account is created only with the password sent along with the code).
 */

/** The server's answers that mean this sign-up can't be finished: start it again. */
const SIGN_UP_AGAIN = new Set(["signup_restart", "signup_password_mismatch"]);

/**
 * The password kept from the sign-up form went with the code and no longer matches: the address
 * was signed up again with another one meanwhile. The screen showed no password field, so the
 * server's "Check it" can't apply there.
 */
export const CHANGED_SINCE =
  "This email was signed up again with a different password after you signed up here. Sign up " +
  "again to get a new code.";

export function verifyRefusal(
  code: string | undefined,
  detail: string,
  keptPassword: boolean,
): { message: string; signUpAgain: boolean } {
  const signUpAgain = code !== undefined && SIGN_UP_AGAIN.has(code);
  const message = keptPassword && code === "signup_password_mismatch" ? CHANGED_SINCE : detail;
  return { message, signUpAgain };
}
