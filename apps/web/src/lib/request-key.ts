/**
 * One id per form submission, sent as the Idempotency-Key header on posts that notify every
 * student (board posts, notices): a retry after a lost answer gets the first answer back
 * instead of posting and pushing twice. The browser makes it (crypto.randomUUID) and keeps it
 * until the post succeeds. Pure, so it runs under `node --test`.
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
