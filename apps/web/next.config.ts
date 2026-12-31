import type { NextConfig } from "next";

import { headerRoutes } from "./src/lib/security-headers";

const nextConfig: NextConfig = {
  headers() {
    // `next build` and `next start` run with NODE_ENV=production; `next dev` does not. Read
    // here, not from src/lib/config.ts, which is server-only and needs BACKEND_URL.
    return headerRoutes({ production: process.env.NODE_ENV === "production" });
  },
};

export default nextConfig;
