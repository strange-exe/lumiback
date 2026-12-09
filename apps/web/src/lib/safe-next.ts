/**
 * Where to go after signing in: the page someone asked for while signed out (an emailed link to
 * /admin/escalations, say). Pure (no Next.js imports) so it runs under `node --test`.
 *
 * Only a path on this site is accepted. Anything a browser could read as another host or a
 * scheme ("//evil.com", "/\evil.com", "https:", "javascript:") is dropped, so the sign-in page
 * can't be used to send people elsewhere (an open redirect).
 */

const MAX_LENGTH = 512;

/**
 * Set by proxy.ts on every request it passes on (overwriting anything the browser sent): the
 * page's path, so a server-side redirect to sign in can say where to come back to.
 */
export const PATH_HEADER = "x-lumiback-path";

/** Any ASCII control character, whitespace or backslash: none belongs in a path we made. */
const UNSAFE = /[\x00-\x20\x7f\\]/;

/** Any origin works here: only "is it still this origin" is asked. */
const BASE = "http://lumiback.invalid";

/** The path to return to, or null to use the default landing page. */
export function safeNext(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_LENGTH) return null;
  if (!value.startsWith("/") || value.startsWith("//") || UNSAFE.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value, BASE);
  } catch {
    return null;
  }
  if (url.origin !== BASE) return null;
  // Hand back the folded path, never the input: "/..//evil.com" folds to "//evil.com", which the
  // router would read as another host. So the check runs on exactly what the browser will follow.
  const path = url.pathname + url.search + url.hash;
  if (path.startsWith("//") || UNSAFE.test(path)) return null;
  const page = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
  if (page === "/sign-in") return null; // back to sign-in would go round in a circle
  return path;
}

/** The sign-in page, remembering `next` when there's somewhere worth returning to. */
export function signInPath(next: string | null): string {
  const path = safeNext(next);
  if (!path || path === "/home") return "/sign-in";
  return `/sign-in?next=${encodeURIComponent(path)}`;
}

/**
 * The path and query of a request, as the page that was asked for. Next.js adds `_rsc` to the
 * requests of client-side navigations; it isn't part of the page's address.
 */
export function requestPath(url: URL): string {
  const params = new URLSearchParams(url.search);
  params.delete("_rsc");
  const query = params.toString();
  return query ? `${url.pathname}?${query}` : url.pathname;
}
