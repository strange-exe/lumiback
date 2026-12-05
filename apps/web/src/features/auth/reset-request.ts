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

/** Where the form goes once the request is sent: the "Check your email" state. */
export function linkSentPath(email: string): string {
  return `/forgot-password?sent=1&email=${encodeURIComponent(email)}`;
}

export function linkSentText(email: string): string {
  return (
    `If ${email} has a Lumiback account, we've sent it a link to choose a new password. ` +
    "The link works for 1 hour, and only the newest one works. Not there? Look in Junk or Spam."
  );
}
