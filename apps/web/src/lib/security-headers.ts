/**
 * Security headers. Pure (no Next.js imports) so it runs under `node --test`.
 *
 * SECURITY_HEADERS go on every response (next.config.ts, through headerRoutes(), which also
 * gives the update feed its cache rule). A production build adds HSTS to them; development,
 * which is plain http on localhost, does not. The Content-Security-Policy is not
 * among them: it needs a fresh nonce per request, so proxy.ts builds it with
 * contentSecurityPolicy() and sets it on both the request (Next.js reads the nonce from there and
 * puts it on its own scripts) and the response. Every page already renders per request (the root
 * layout reads the session cookie), which nonces require.
 * Guide: node_modules/next/dist/docs/01-app/02-guides/content-security-policy.md
 */
export const SECURITY_HEADERS: { key: string; value: string }[] = [
  // Nothing frames the site (no iframe in the web app; the mobile app's map WebView loads its
  // own inline HTML). The CSP's frame-ancestors says the same to browsers that support it.
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Location: live sharing, gate check-out and office help, all on this site. Nothing here uses
  // the camera, microphone or payments, so no page (or anything injected into one) may ask.
  {
    key: "Permissions-Policy",
    value: "geolocation=(self), camera=(), microphone=(), payment=(), usb=()",
  },
];

/**
 * Browsers that have seen this use https only, for two years, for the host that sent it and any
 * host under it. Sent by the site's own subdomain it does not reach the parent domain. No
 * `preload`: that is a decision for the whole parent domain and is slow to undo
 * (hstspreload.org). To withdraw it, serve max-age=0 over https; removing the header is not
 * enough.
 */
export const HSTS: { key: string; value: string } = {
  key: "Strict-Transport-Security",
  value: "max-age=63072000; includeSubDomains",
};

/** OpenStreetMap's standard tiles (components/map/LiveMap.tsx). */
const MAP_TILES = "https://tile.openstreetmap.org";

/**
 * The routes next.config.ts gives headers() (checked before /public files): SECURITY_HEADERS
 * everywhere (with HSTS in production), and a short cache for the in-app update feed. The
 * installed app asks for the feed with no-store, but a CDN in front of the site (Cloudflare,
 * Vercel) could otherwise hold an old copy and delay a new build, a security fix included.
 * Browsers revalidate every time; a CDN may keep it 5 minutes at most.
 */
export function headerRoutes({
  production,
}: {
  production: boolean;
}): { source: string; headers: { key: string; value: string }[] }[] {
  return [
    { source: "/:path*", headers: production ? [...SECURITY_HEADERS, HSTS] : SECURITY_HEADERS },
    {
      source: "/app/android.json",
      headers: [
        { key: "Cache-Control", value: "public, max-age=0, s-maxage=300, must-revalidate" },
      ],
    },
  ];
}

/**
 * The page's policy for one response.
 *
 * Scripts: only ones carrying this response's nonce, and what they load ('strict-dynamic'), so
 * an injected <script> or inline handler never runs. Development adds 'unsafe-eval', which
 * React's dev error stacks need (never production).
 *
 * Styles keep 'unsafe-inline': React renders style props as style attributes (progress bars,
 * the tour's spotlight, the kiosk countdown) and Leaflet positions its tiles the same way. A
 * style can't run code, so the script rules above are what stop XSS.
 *
 * The browser fetches from this site (app calls go through its /api routes), the map tiles, and
 * the API's own origin: the gate kiosk polls /kiosk/qr and /health there directly, so a kiosk
 * left running keeps only the API awake (KioskScreen). Pass that origin alone, never a scheme
 * or wildcard. Development also allows the dev server's live-reload socket.
 */
export function contentSecurityPolicy(
  nonce: string,
  { dev, apiOrigin }: { dev: boolean; apiOrigin: string },
): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${MAP_TILES}`,
    "font-src 'self'",
    `connect-src 'self' ${apiOrigin}${dev ? " ws: wss:" : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join("; ");
}

/** 128 random bits, base64: unguessable, and fresh for every request. */
export function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}
