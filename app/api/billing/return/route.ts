import { createClient } from "@/lib/supabase/server";

/**
 * Where Dodo's checkout and portal send people back. Signed in here: on to Settings → Plan, which waits for the
 * webhook. Not signed in here: that happens when Saxi is installed as an app, because Dodo's page then opens in a
 * browser window that doesn't share the app's sign-in (both test payments on 2026-11-16 ended on the sign-in screen).
 * They get a plain page instead; the app re-reads the plan when it comes back to the front.
 * Under /api so the sign-in redirect (proxy.ts) doesn't catch it. Dodo adds its own query (ids, status, the buyer's
 * email): none of it is read or passed on. The webhook decides, never this link.
 */
export async function GET(request: Request) {
  const { data } = await (await createClient()).auth.getClaims();
  if (data?.claims?.sub) return Response.redirect(new URL("/settings?plan=back", request.url), 303);
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Saxi</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font:16px/1.5 Inter,system-ui,sans-serif;background:#fff;color:#1a1a1a}main{max-width:22rem;padding:2rem;text-align:center}h1{font-size:1.5rem;margin:0 0 .5rem}a{color:#7c3aed}@media(prefers-color-scheme:dark){body{background:#0f0a1e;color:#f5f5f5}a{color:#ff9933}}</style></head>
<body><main><h1>You're all set</h1><p>Close this page and go back to Saxi. Your plan shows in Settings → Plan.</p><p><a href="/settings#plan">Open Saxi here</a></p></main></body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
}
