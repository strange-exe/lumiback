/**
 * One id per form submission, sent as the Idempotency-Key header on posts that notify every
 * student (board posts, notices): a retry after a lost answer gets the first answer back
 * instead of posting and pushing twice. The browser makes it (newRequestKey) and keeps it while
 * the content stays the same and the post hasn't succeeded (keyFor). Pure, so it runs under
 * `node --test`.
 */

export const REQUEST_KEY_FIELD = "request_key";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The form's request key when it is an id; nothing otherwise (sent without one). */
export function requestKeyFrom(form: FormData): string | undefined {
  const value = form.get(REQUEST_KEY_FIELD);
  return typeof value === "string" && ID.test(value) ? value : undefined;
}

export function idempotencyHeaders(key: string | undefined): Record<string, string> {
  return key ? { "Idempotency-Key": key } : {};
}

type RandomSource = Partial<Pick<Crypto, "randomUUID" | "getRandomValues">>;

/**
 * A new key (a version 4 UUID), or null when this browser has no crypto (then the post is sent
 * without one, as before). crypto.randomUUID exists only in secure contexts, so a page opened
 * over plain http (a LAN address) builds one from getRandomValues, which every context has.
 */
export function newRequestKey(source: RandomSource = globalThis.crypto ?? {}): string | null {
  try {
    if (typeof source?.randomUUID === "function") return source.randomUUID();
  } catch {
    // Not allowed here: fall through to getRandomValues.
  }
  if (typeof source?.getRandomValues !== "function") return null;
  const bytes = source.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 9562 variant
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** What a form sends, without its key and in a fixed order: same content, same string. */
export function formContent(form: FormData): string {
  const fields: [string, string][] = [];
  form.forEach((value, name) => {
    if (name === REQUEST_KEY_FIELD) return;
    fields.push([name, typeof value === "string" ? value : value.name]);
  });
  fields.sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : x > y ? 1 : 0) : a < b ? -1 : 1));
  return JSON.stringify(fields);
}

/** A key and the content it was first sent with. */
export type HeldKey = { key: string; content: string };

/**
 * The key to send with this content: the held one while the content is unchanged (a retry
 * after a lost answer), a new one once anything changed (Recall turned on, the text or hostels
 * edited). The API refuses a key reused with other content rather than replay an answer that
 * was about something else.
 */
export function keyFor(
  held: HeldKey | null,
  content: string,
  make: () => string | null = newRequestKey,
): HeldKey | null {
  if (held !== null && held.content === content) return held;
  const key = make();
  return key === null ? null : { key, content };
}
