/**
 * One id per form submission, sent as the Idempotency-Key header on posts that notify every
 * student (board posts, office notices): a retry after a lost answer (OFFLINE, though the
 * server may have saved it) gets the first answer back instead of posting and pushing twice.
 * Screens keep one (keyFor) while the content stays the same and until the post succeeds.
 *
 * The key only has to be unique for this person within a day (the server keeps it per sender
 * for 24 hours); it is no secret, so Math.random is enough where Web Crypto is missing.
 */

function randomHex(digits: number): string {
  let out = "";
  for (let i = 0; i < digits; i++) out += Math.floor(Math.random() * 16).toString(16);
  return out;
}

/** A version 4 UUID. */
export function newRequestKey(): string {
  const native = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID;
  if (native) return native.call((globalThis as { crypto: object }).crypto);
  const variant = "89ab"[Math.floor(Math.random() * 4)];
  return `${randomHex(8)}-${randomHex(4)}-4${randomHex(3)}-${variant}${randomHex(3)}-${randomHex(12)}`;
}

/** A request's content as a string, object keys sorted (at any depth): same content, same string. */
export function contentOf(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : v,
  );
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
  make: () => string = newRequestKey,
): HeldKey {
  return held !== null && held.content === content ? held : { key: make(), content };
}

export function idempotencyHeaders(key: string | undefined): Record<string, string> {
  return key ? { "Idempotency-Key": key } : {};
}
