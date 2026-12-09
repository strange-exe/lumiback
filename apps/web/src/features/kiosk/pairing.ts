/**
 * Pairing a gate tablet with a short code (POST /kiosk/pair): an admin makes the code on Admin,
 * Gates, someone types it here, and the tablet gets the gate's kiosk token. Mirrors the server's
 * reading of a code (app/security/gate_codes.py normalize_pairing_code).
 */

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32: no I, L, O, U
export const PAIRING_CODE_LENGTH = 8;
const LOOKALIKES: Record<string, string> = { O: "0", I: "1", L: "1" };
const REFUSED = "That code didn't work. Make a new one on Admin, Gates, and try again.";

/** The code as the server reads it (no spaces or dashes, look-alikes fixed), or null. */
export function normalizePairingCode(raw: string): string | null {
  const code = [...raw.toUpperCase().replace(/[\s-]/g, "")].map((c) => LOOKALIKES[c] ?? c).join("");
  if (code.length !== PAIRING_CODE_LENGTH) return null;
  return [...code].every((c) => ALPHABET.includes(c)) ? code : null;
}

export type PairingAnswer =
  | { kind: "paired"; token: string; gate: string }
  | { kind: "refused"; message: string }
  | { kind: "busy" }
  | { kind: "error" };

type PairingProblem = Exclude<PairingAnswer["kind"], "paired" | "refused">;

/** What the tablet says when pairing didn't happen for a reason other than the code. */
export const PAIRING_PROBLEMS: Record<PairingProblem, string> = {
  // The limit may be the one for every tablet together, so a right code can get this too.
  busy: "Too many tries just now. Wait a few minutes and try again, or ask an admin for a kiosk link from Admin, Gates and open it here.",
  error: "Couldn't reach Lumiback. Check the tablet's Wi-Fi or mobile data, then try again.",
};

/** What a /kiosk/pair response means for the tablet. */
export function pairingAnswer(status: number, body: unknown): PairingAnswer {
  const fields = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  if (status === 200) {
    const { kiosk_token: token, gate_name: gate } = fields;
    return typeof token === "string" && token && typeof gate === "string"
      ? { kind: "paired", token, gate }
      : { kind: "error" };
  }
  if (status === 400 || status === 422) {
    const detail = fields.detail;
    return { kind: "refused", message: typeof detail === "string" ? detail : REFUSED };
  }
  if (status === 429) return { kind: "busy" };
  return { kind: "error" };
}
