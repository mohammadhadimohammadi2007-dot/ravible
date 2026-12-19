import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  distDir: process.env.RAVIBLE_LOCAL_BUILD === "1" ? ".next-local" : ".next",
  reactStrictMode: true,
  poweredByHeader: false,
  compress: true,
  devIndicators: false,
  productionBrowserSourceMaps: false,

  experimental: {
    ...(process.env.RAVIBLE_LOCAL_BUILD === "1" ? { cpus: 2 } : {}),
    // Tree-shakes barrel imports for these packages at build time. Without
    // it, `import { Play } from "lucide-react"` drags the whole icon set;
    // with it, only Play lands in the bundle. Same story for framer-motion
    // and every Radix module.
    optimizePackageImports: [
      "lucide-react",
      "framer-motion",
      "@radix-ui/react-dialog",
      "@radix-ui/react-dropdown-menu",
      "@radix-ui/react-scroll-area",
      "@radix-ui/react-select",
      "@radix-ui/react-slider",
      "@radix-ui/react-tooltip",
    ],
  },

  images: {
    remotePatterns: [
      { protocol: "https", hostname: "i.ytimg.com" },
      { protocol: "https", hostname: "*.googleusercontent.com" },
      { protocol: "https", hostname: "i.scdn.co" },
      { protocol: "https", hostname: "is1-ssl.mzstatic.com" },
      { protocol: "https", hostname: "is2-ssl.mzstatic.com" },
      { protocol: "https", hostname: "is3-ssl.mzstatic.com" },
      { protocol: "https", hostname: "is4-ssl.mzstatic.com" },
      { protocol: "https", hostname: "is5-ssl.mzstatic.com" },
      { protocol: "https", hostname: "a1.mzstatic.com" },
      { protocol: "https", hostname: "a5.mzstatic.com" },
    ],
  },

  // Fallback headers layer. Middleware adds the dynamic CSP per request; this
  // guarantees baseline hardening even if middleware is bypassed.
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
