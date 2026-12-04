import type { NextConfig } from "next";

// What a page may load and talk to (L4 check, 2026-11-14): itself, the database (data, sign-in, Realtime, recordings)
// and Cloudflare's captcha on the login page; Gemini, Trello and email are called from the server only. So a script
// that got in can't send notes elsewhere or load more code. ponytail: inline scripts stay allowed (Next's own); per-
// request nonces would make every page dynamic. Not in dev, where React needs eval.
const db = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self' ${db} ${db.replace(/^https:/, "wss:")} https://challenges.cloudflare.com`,
  `media-src 'self' blob: ${db}`,
  "frame-src https://challenges.cloudflare.com",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  // The running version, for the source link in Settings (lib/legal.ts): the commit Vercel built, when it says.
  env: { NEXT_PUBLIC_VERSION: (process.env.VERCEL_GIT_COMMIT_SHA ?? "").slice(0, 7) },
  poweredByHeader: false,                                      // no "X-Powered-By: Next.js" (W5)
  // A fully prefetched tab (components/app-boot.tsx) is shown from the phone's copy for up to 60 s, then fetched again
  // in the background; an apply or archive refreshes it at once (router.refresh). The default, 5 min, was too stale.
  experimental: { staleTimes: { static: 60 } },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  // Route handlers read prompts/*.md at runtime; ship them with the functions.
  outputFileTracingIncludes: {
    "/api/**": ["./prompts/**"],
  },
  // The app's first address still answered with the whole app (W5, D4). Everything on it now goes to app.saxi.me.
  // Nothing has used it since the move: Vercel's logs of the 7 days before 2026-11-28 show only the audit's own scans.
  async redirects() {
    return [{ source: "/:path*", has: [{ type: "host", value: "sakshi-steel.vercel.app" }], destination: "https://app.saxi.me/:path*", permanent: true }];
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=()" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },   // a page Saxi opens, or that opened Saxi, gets no handle on its window
          // Vercel sends its own on a custom domain; this one is for a copy hosted elsewhere.
          ...(process.env.NODE_ENV === "production" ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }] : []),
          ...(process.env.NODE_ENV === "production" ? [{ key: "Content-Security-Policy", value: CSP }] : []),
        ],
      },
      {
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'" },
        ],
      },
    ];
  },
};

export default nextConfig;
