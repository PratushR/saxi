import { TERMS_VERSION } from "@/lib/legal";
import { unsubscribeOk } from "@/lib/lifecycle";
import { createAdminClient } from "@/lib/supabase/admin";

// The "Stop these emails" link in every tip (lib/lifecycle.ts asTip). No sign-in: the link's code proves it came from
// an email we sent to that person. Opening the link (GET) only asks, because mail scanners open links by themselves;
// the button, and a mail app's own Unsubscribe button (a POST, RFC 8058), turn "Tips and offers by email" off.

const page = (body: string, status = 200) => new Response(
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Saxi</title>
<style>body{font:17px/1.5 system-ui,sans-serif;max-width:26rem;margin:18vh auto 0;padding:0 1.25rem;color:#1a1523;background:#fff}h1{font-size:1.4rem;margin:0 0 .5rem}p{margin:0 0 1rem;color:#5b5566}button{font:inherit;font-weight:600;height:2.9rem;padding:0 1.2rem;border:0;border-radius:.8rem;background:#7c3aed;color:#fff}
@media (prefers-color-scheme:dark){body{background:#0f0a1e;color:#f3f0fa}p{color:#b3abc4}button{background:#ff9933;color:#1a1005}}</style></head><body>${body}</body></html>`,
  { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
);

const who = (request: Request) => {
  const q = new URL(request.url).searchParams;
  const [u, t] = [q.get("u") ?? "", q.get("t") ?? ""];
  return unsubscribeOk(u, t) ? u : null;
};
const BAD = "<h1>This link doesn't work</h1><p>To stop tips from Saxi, open Settings → Privacy in the app, or write to hello@saxi.me.</p>";

export function GET(request: Request) {
  if (!who(request)) return page(BAD, 400);
  return page('<h1>Stop tips from Saxi?</h1><p>No more tips or offers by email. Emails about your account still arrive: sign-in codes, your trial, your plan.</p><form method="post"><button type="submit">Stop these emails</button></form>');
}

export async function POST(request: Request) {
  const userId = who(request);
  if (!userId) return page(BAD, 400);
  const { error } = await createAdminClient().from("consents").insert({ user_id: userId, kind: "marketing", granted: false, version: TERMS_VERSION });
  if (error && error.code !== "23503") {                      // 23503: the account is gone, so nothing is sent anyway
    console.error("unsubscribe", error.message);
    return page("<h1>That didn't go through</h1><p>Try again in a minute, or write to hello@saxi.me.</p>", 500);
  }
  return page("<h1>Done</h1><p>Saxi won't send you tips or offers. To get them again: Settings → Privacy in the app.</p>");
}
