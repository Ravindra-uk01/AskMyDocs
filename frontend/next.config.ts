import type { NextConfig } from "next";

/**
 * The browser only ever talks to this Next.js origin. /api/* is proxied to Express,
 * so the auth cookie is first-party (works in Safari, SameSite=Lax is enough, no CORS).
 * API_ORIGIN is read at BUILD time: set it in Vercel / the Docker build args.
 */
const API_ORIGIN = process.env.API_ORIGIN ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  output: "standalone", // small Docker image
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  experimental: {
    // Because src/proxy.ts exists, Next buffers request bodies (default cap 10 MB) even for
    // /api rewrites, which truncated large PDF uploads. Keep this above the API's 20 MB limit.
    proxyClientMaxBodySize: "25mb",
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_ORIGIN}/api/:path*` }];
  },
};

export default nextConfig;
