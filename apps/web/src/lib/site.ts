import type { Metadata, MetadataRoute } from "next";

/**
 * The public address of the site, for link previews (metadataBase), robots.txt and the sitemap.
 * Pure (no Next.js runtime imports) so it runs under `node --test`; config.ts reads WEB_URL.
 */

/** Where the site is deployed (render.yaml): the default when WEB_URL isn't set. */
const DEPLOYED_ORIGIN = "https://lumiback.abhinesh.codes";

export function siteOrigin(raw: string | undefined): string {
  if (!raw) return DEPLOYED_ORIGIN;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("WEB_URL must be an http(s) URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("WEB_URL must be an http(s) URL.");
  }
  return url.origin;
}

/** Pages anyone can read; everything else is someone's own (and says noindex). */
export const PUBLIC_PAGES = ["/", "/privacy", "/download", "/whats-new", "/join"] as const;

/**
 * Crawlers may read every page: the private ones carry a noindex tag, which a Disallow would
 * hide (Google can still list a disallowed URL it finds linked). Only the API routes, which
 * serve no pages, are off limits.
 */
export function robotsFor(origin: string): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/api/"] },
    sitemap: `${origin}/sitemap.xml`,
  };
}

export function sitemapFor(origin: string): MetadataRoute.Sitemap {
  return PUBLIC_PAGES.map((path) => ({ url: `${origin}${path === "/" ? "" : path}` }));
}

/**
 * What every link preview shares; a page with its own openGraph spreads this first (a page's
 * openGraph replaces its parent's whole, image included). The card is public/og.png, made from
 * the app icon.
 */
export const OPEN_GRAPH_BASE = {
  siteName: "Lumiback",
  type: "website",
  locale: "en_IN",
  images: [{ url: "/og.png", width: 1200, height: 630, alt: "Lumiback: head out, get back safe" }],
} satisfies NonNullable<Metadata["openGraph"]>;

/** The /join link students send to family (share/InviteCode.tsx): its preview reads as the invite. */
export const JOIN_OPEN_GRAPH = {
  ...OPEN_GRAPH_BASE,
  title: "Follow someone home on Lumiback",
  description:
    "A Lumiback student invited you to follow them home. Enter their code; you see their location only after they approve you, and it stops when they stop sharing.",
  url: "/join",
} satisfies NonNullable<Metadata["openGraph"]>;
