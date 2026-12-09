import type { MetadataRoute } from "next";

import { SITE_URL } from "@/lib/config";
import { robotsFor } from "@/lib/site";

/** /robots.txt (lib/site.ts says why private pages use noindex rather than Disallow). */
export default function robots(): MetadataRoute.Robots {
  return robotsFor(SITE_URL);
}
