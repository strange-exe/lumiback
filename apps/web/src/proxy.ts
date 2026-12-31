import { NextResponse, type NextRequest } from "next/server";

import { clientIpFrom, visitorHeaders } from "@/lib/client-ip";
import { BACKEND_URL, INTERNAL_API_SECRET, IP_TRUST, IS_PRODUCTION } from "@/lib/config";
import {
  ACCESS_COOKIE,
  ACCESS_MAX_AGE,
  COOKIE_BASE,
  REFRESH_COOKIE,
  REFRESH_MAX_AGE,
} from "@/lib/cookies";
import { isAssetPath, whenRefreshUnavailable } from "@/lib/refresh-policy";
import { PATH_HEADER, requestPath } from "@/lib/safe-next";
import { contentSecurityPolicy, newNonce } from "@/lib/security-headers";
import type { TokenPair } from "@/lib/types";

/**
 * Refresh results keyed by the refresh token that was spent.
 *
 * The backend revokes a whole login if a spent refresh token is ever presented again. Requests
 * that arrive together (or before the browser has stored the new cookies) all carry the same old
 * token, so they must share ONE refresh instead of each spending it. Results are kept briefly for
 * stragglers. Per server process; a multi-instance deploy needs sticky sessions or a shared store.
 */
const REUSE_WINDOW_MS = 30_000;

/** The kiosk polls the API from the browser, so the CSP allows its origin (security-headers.ts). */
const API_ORIGIN = new URL(BACKEND_URL).origin;

/**
 * "rejected": the backend refused the token (spent, expired, revoked), so the login is over.
 * "unavailable": the backend couldn't answer (asleep on the free tier, restarting, overloaded):
 * the token may still be good, so it's kept and the next request tries again.
 */
type Refresh = { kind: "ok"; tokens: TokenPair } | { kind: "rejected" } | { kind: "unavailable" };

const recent = new Map<string, { result: Promise<Refresh>; at: number }>();

function refreshOnce(token: string, clientIp: string | null): Promise<Refresh> {
  const now = Date.now();
  for (const [key, entry] of recent) if (now - entry.at > REUSE_WINDOW_MS) recent.delete(key);

  const cached = recent.get(token);
  if (cached) return cached.result;

  const result: Promise<Refresh> = fetch(`${BACKEND_URL}/auth/refresh`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...visitorHeaders(clientIp, INTERNAL_API_SECRET),
    },
    body: JSON.stringify({ refresh_token: token }),
    cache: "no-store",
  })
    .then(async (r): Promise<Refresh> => {
      if (r.ok) return { kind: "ok", tokens: (await r.json()) as TokenPair };
      // 4xx other than rate limiting means the backend looked at the token and said no.
      return r.status >= 400 && r.status < 500 && r.status !== 429
        ? { kind: "rejected" }
        : { kind: "unavailable" };
    })
    .catch((): Refresh => ({ kind: "unavailable" }));
  recent.set(token, { result, at: now });
  // Requests arriving together still share this attempt, but a failure isn't remembered: the
  // next request after it tries again instead of reusing "unavailable" for 30 seconds.
  void result.then((r) => {
    if (r.kind === "unavailable" && recent.get(token)?.result === result) recent.delete(token);
  });
  return result;
}

function cookieHeader(request: NextRequest, overrides: Record<string, string | null>): string {
  const jar = new Map(request.cookies.getAll().map((c) => [c.name, c.value]));
  for (const [name, value] of Object.entries(overrides)) {
    if (value === null) jar.delete(name);
    else jar.set(name, value);
  }
  return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  // A fresh nonce per request (security-headers.ts). Next.js reads it from the request's CSP
  // header and puts it on its own scripts; the browser enforces the response's copy.
  const csp = contentSecurityPolicy(newNonce(), { dev: !IS_PRODUCTION, apiOrigin: API_ORIGIN });
  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", csp);
  // The page asked for, so a redirect to sign in can come back here (lib/safe-next.ts). Always
  // overwritten, so a browser can't supply its own (and the value is checked again on use).
  headers.set(PATH_HEADER, requestPath(request.nextUrl));
  const secured = (response: NextResponse): NextResponse => {
    response.headers.set("Content-Security-Policy", csp);
    return response;
  };
  const next = (): NextResponse => secured(NextResponse.next({ request: { headers } }));

  const access = request.cookies.get(ACCESS_COOKIE)?.value;
  const refresh = request.cookies.get(REFRESH_COOKIE)?.value;
  // An asset path gets the CSP and nothing else (see isAssetPath and the matcher below).
  if (access || !refresh || isAssetPath(request.nextUrl.pathname)) return next();

  const clientIp = clientIpFrom(request.headers, IP_TRUST);
  const outcome = await refreshOnce(refresh, clientIp);
  // The backend is down for a moment: keep the refresh cookie instead of signing the person out.
  // A page goes on without an access token; an API call is told to try again (see the policy).
  if (outcome.kind === "unavailable") {
    if (whenRefreshUnavailable(request.nextUrl.pathname) === "continue") return next();
    return secured(
      NextResponse.json(
        { detail: "The server is starting up. Try again in a moment." },
        { status: 503, headers: { "Retry-After": "5", "Cache-Control": "no-store" } },
      ),
    );
  }
  const tokens = outcome.kind === "ok" ? outcome.tokens : null;

  // Downstream pages and actions must see the updated cookies on THIS request...
  headers.set(
    "cookie",
    cookieHeader(request, {
      [ACCESS_COOKIE]: tokens?.access_token ?? null,
      [REFRESH_COOKIE]: tokens?.refresh_token ?? null,
    }),
  );
  const response = next();

  // ...and the browser must store them for the next one.
  if (tokens) {
    response.cookies.set(ACCESS_COOKIE, tokens.access_token, {
      ...COOKIE_BASE,
      maxAge: ACCESS_MAX_AGE,
    });
    response.cookies.set(REFRESH_COOKIE, tokens.refresh_token, {
      ...COOKIE_BASE,
      maxAge: REFRESH_MAX_AGE,
    });
  } else {
    response.cookies.delete(REFRESH_COOKIE); // spent, expired, or revoked: sign in again
  }
  return response;
}

// app/android.json is the update feed: a static file that security-headers.ts marks shareable by
// the CDN (public, s-maxage=300). The proxy must not run on it, or a session refresh would set the
// visitor's new tokens as cookies on a response a shared cache may keep and hand to someone else.
//
// Paths that look like an image or the manifest are not excluded: when no such file exists the
// answer is the HTML not-found page, which needs the CSP like any other page. The proxy gives
// them the header and never refreshes a session on them (isAssetPath), for the reason above.
//
// .well-known/ holds assetlinks.json, which Android fetches to verify the app's gate links: it
// must answer as plain JSON with no redirect, no cookie, and no wait on a sleeping API.
export const config = {
  matcher: ["/((?!_next/static|_next/image|app/android\\.json$|\\.well-known/).*)"],
};
