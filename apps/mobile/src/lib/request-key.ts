/**
 * One id per form submission, sent as the Idempotency-Key header on posts that notify every
 * student (board posts, office notices): a retry after a lost answer (OFFLINE, though the
 * server may have saved it) gets the first answer back instead of posting and pushing twice.
 * Screens make one per submission and keep it until the post succeeds.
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

export function idempotencyHeaders(key: string | undefined): Record<string, string> {
  return key ? { "Idempotency-Key": key } : {};
}
