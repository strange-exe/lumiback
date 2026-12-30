import type { NextConfig } from "next";

import { headerRoutes } from "./src/lib/security-headers";

const nextConfig: NextConfig = {
  headers() {
    return headerRoutes();
  },
};

export default nextConfig;
