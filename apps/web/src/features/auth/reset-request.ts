/**
 * Forgot password: the backend emails a one-time link (/set-password#t=...) that works for
 * 1 hour, and only the newest one works. The request carries the email and nothing else.
 */

export const NEED_EMAIL = "Enter your university email.";

export const LINK_RESENT =
  "If that account exists, a new link is on its way. Use it: older links stop working.";

export type ResetRequest = { email: string } | { error: string; fields: { email: string } };

export function resetRequest(form: FormData): ResetRequest {
  const raw = form.get("email");
  const email = (typeof raw === "string" ? raw : "").trim().toLowerCase();
  if (!email.includes("@")) return { error: NEED_EMAIL, fields: { email } };
  return { email };
}

/**
 * The form's answer once the request is sent: the "Check your email" state. The address stays
 * in the form state, never in a URL (history, server and proxy logs keep URLs).
 */
export function linkSent(email: string): { error: null; sentTo: string } {
  return { error: null, sentTo: email };
}

/**
 * The sign-in lockout's "Reset password" hands the typed email to the reset page through this
 * tab's sessionStorage (read once, then removed), so it never goes into the URL.
 */
export const RESET_EMAIL_KEY = "lumiback.reset-email";

type SmallStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function rememberResetEmail(storage: SmallStorage, email: string): void {
  try {
    storage.setItem(RESET_EMAIL_KEY, email.trim().toLowerCase());
  } catch {
    // Storage blocked: the student types the email again.
  }
}

export function takeResetEmail(storage: SmallStorage): string | null {
  try {
    const value = storage.getItem(RESET_EMAIL_KEY);
    storage.removeItem(RESET_EMAIL_KEY);
    return value && /^[^\s@<>]+@[^\s@<>]+$/.test(value) && value.length <= 254 ? value : null;
  } catch {
    return null;
  }
}

export function linkSentText(email: string): string {
  return (
    `If ${email} has a Lumiback account, we've sent it a link to choose a new password. ` +
    "The link works for 1 hour, and only the newest one works. Not there? Look in Junk or Spam."
  );
}
