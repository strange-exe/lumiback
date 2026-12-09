import type { MetadataRoute } from "next";

import { SITE_URL } from "@/lib/config";
import { sitemapFor } from "@/lib/site";

/** /sitemap.xml: the public pages only (lib/site.ts). */
export default function sitemap(): MetadataRoute.Sitemap {
  return sitemapFor(SITE_URL);
}
