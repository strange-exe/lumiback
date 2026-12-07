/**
 * Handing a student's email from one auth page to the next without putting it in the URL
 * (browser history on shared lab PCs, and host and proxy logs, keep URLs). It goes through this
 * tab's sessionStorage instead and is read once, then removed. Pure so it runs under `node --test`.
 *
 * - "sign-in": a password just set or an email just verified, to fill in on /sign-in.
 * - "verify": an address waiting for its code, for /verify (a reload after sign-up, or signing
 *   in to an unverified address).
 * - "reset": the sign-in lockout and the change-password page, for /forgot-password.
 */

export type Handoff = "sign-in" | "verify" | "reset";

export type SmallStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const KEYS: Record<Handoff, string> = {
  "sign-in": "lumiback.sign-in-email",
  verify: "lumiback.verify-email",
  reset: "lumiback.reset-email",
};

export function handEmail(storage: SmallStorage, to: Handoff, email: string): void {
  try {
    storage.setItem(KEYS[to], email.trim().toLowerCase());
  } catch {
    // Storage blocked: the student types the email again.
  }
}

export function takeEmail(storage: SmallStorage, to: Handoff): string | null {
  try {
    const value = storage.getItem(KEYS[to]);
    storage.removeItem(KEYS[to]);
    return value && /^[^\s@<>]+@[^\s@<>]+$/.test(value) && value.length <= 254 ? value : null;
  } catch {
    return null;
  }
}
