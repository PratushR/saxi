// The live check of what two outside audits of the watcher changed on the server (compliance/watcher-audits-2026-11-28.md):
// a throwaway person with a linked computer uploads windows the way the watcher does. Screen words are scrubbed
// again on arrival, a window is a day long at most, and nothing from inside a pause is kept, also when the pause was
// ended before the watcher heard of it. 9 checks; exit code 1 if one fails. Every window ends in the last two minutes,
// so nothing is filed into sessions (no AI call). One email: the welcome, to a resend.dev test inbox.
// Run: npx tsx --env-file=.env tools/smoke-watcher.ts [https://app.saxi.me]
import { createHash, randomBytes } from "node:crypto";
import { createServerClient } from "@supabase/ssr";
import { TERMS_VERSION } from "@/lib/legal";
import { createAdminClient } from "@/lib/supabase/admin";

const APP = (process.argv[2] ?? "https://app.saxi.me").replace(/\/$/, "");
const admin = createAdminClient();
let failed = 0;
const check = (label: string, ok: boolean, detail = "") => { if (!ok) failed++; console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  (${detail})` : ""}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const email = `delivered+watcher-${randomBytes(4).toString("hex")}@resend.dev`;
  const made = await admin.auth.admin.createUser({ email, email_confirm: true, user_metadata: { timezone: "Asia/Kolkata", full_name: "Watcher smoke" } });
  if (made.error) throw made.error;
  const uid = made.data.user.id;
  console.log("throwaway", uid);
  try {
    // Signed in as the app's server sees a browser: the cookies @supabase/ssr sets (as tools/smoke-security.ts does).
    const jar = new Map<string, string>();
    const ssr = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (all) => { for (const c of all) if (c.value) jar.set(c.name, c.value); else jar.delete(c.name); } },
    });
    const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
    if (link.error) throw link.error;
    const signed = await ssr.auth.verifyOtp({ type: "email", token_hash: link.data.properties.hashed_token });
    if (signed.error) throw signed.error;
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const call = async (path: string, o: { body?: unknown; bearer?: string } = {}) => {
      const res = await fetch(APP + path, {
        method: o.body === undefined ? "GET" : "POST", redirect: "manual",
        headers: { ...(o.bearer ? { authorization: `Bearer ${o.bearer}` } : { cookie }), "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors",
          ...(o.body === undefined ? {} : { "content-type": "application/json" }) },
        body: o.body === undefined ? undefined : JSON.stringify(o.body),
      });
      const text = await res.text();
      let json: Record<string, unknown> | null = null;
      try { json = JSON.parse(text); } catch { /* not JSON */ }
      return { status: res.status, json, text };
    };
    const agree = await call("/api/consent", { body: { version: TERMS_VERSION, terms: true, ai: true, marketing: false } });
    if (agree.status !== 200) throw new Error(`I agree: ${agree.status} ${agree.text.slice(0, 120)}`);

    // A linked computer, put there directly: no link email for a check.
    const pcToken = randomBytes(32).toString("base64url");
    const linked = await admin.from("pc_links").insert({
      token_hash: createHash("sha256").update(pcToken).digest("hex"), device: "Watcher smoke PC", os: "windows",
      code: Array.from(randomBytes(8), (b) => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[b % 32]).join(""), user_id: uid, linked_at: new Date().toISOString(),
    });
    if (linked.error) throw linked.error;
    const win = (from: number, to: number, screen?: string) => ({ id: crypto.randomUUID(), app: "code.exe", title: "zz watcher smoke", started_at: new Date(from).toISOString(), ended_at: new Date(to).toISOString(), ...(screen ? { screen } : {}) });
    const upload = (events: unknown[]) => call("/api/activity", { bearer: pcToken, body: { device: "Watcher smoke PC", events } });
    const row = async (id: string) => (await admin.from("activity").select("screen, started_at, ended_at").eq("user_id", uid).eq("id", id).maybeSingle()).data;

    const screenOn = await call("/api/activity/tracking", { body: { action: "screen-on" } });
    check("reading the screen turned on", screenOn.status === 200 && screenOn.json?.screen === true, `${screenOn.status} ${screenOn.text.slice(0, 80)}`);
    const now = Date.now();
    const words = win(now - 120_000, now - 100_000, "Quarterly planning | Password hunter2 · roadmap 482913 alice@example.com");
    const long = win(now - 3 * 86_400_000, now - 60_000);
    const first = await upload([words, long]);
    check("two windows stored", first.status === 200 && first.json?.stored === 2, `${first.status} ${first.text.slice(0, 80)}`);
    const kept = await row(words.id);
    check("an older watcher's screen words are scrubbed on arrival", kept?.screen === "Quarterly planning · roadmap", JSON.stringify(kept?.screen));
    const day = await row(long.id);
    check("a window that says three days is kept as its last day", Boolean(day) && Date.parse(day!.ended_at) - Date.parse(day!.started_at) === 86_400_000, `${day?.started_at} → ${day?.ended_at}`);

    // The pause's times are Saxi's clock, and this computer's can be seconds off it: the windows below are placed by
    // Saxi's clock (the pause began an hour before the end it answers with).
    const asked = Date.now();
    const pause = await call("/api/activity/tracking", { body: { action: "pause" } });
    check("paused for an hour", pause.status === 200 && typeof pause.json?.paused_until === "string", `${pause.status}`);
    const from = Date.parse(String(pause.json?.paused_until)) - 3_600_000;
    console.log(`  (this computer's clock is about ${Math.round((asked - from) / 100) / 10} s ahead of Saxi's, the request's own time included)`);
    await sleep(4000);
    const during = await upload([win(from + 500, from + 1500)]);
    check("nothing from inside the pause is kept", during.status === 200 && during.json?.stored === 0 && Boolean(during.json?.paused_until), `${during.status} ${during.text.slice(0, 80)}`);
    const on = await call("/api/activity/tracking", { body: { action: "on" } });
    check("resumed", on.status === 200 && on.json?.paused_until === null, `${on.status}`);
    await sleep(4000);
    const saxiNow = from + (Date.now() - asked);      // never earlier than Saxi's own "now"
    const late = await upload([win(from + 600, from + 1400), win(saxiNow - 2500, saxiNow - 2000)]);
    check("after resuming, a window from inside the pause is still dropped, one from after it is kept",
      late.status === 200 && late.json?.stored === 1 && late.json?.paused_until === null, `${late.status} ${late.text.slice(0, 80)}`);
    const odd = await call("/api/activity?from=1&to=2");
    check("an odd time in the question is answered, not passed to the database", odd.status === 200 && Array.isArray(odd.json?.events), `${odd.status} ${odd.text.slice(0, 80)}`);
  } finally {
    const gone = await admin.auth.admin.deleteUser(uid);
    const left = await admin.from("activity").select("id", { count: "exact", head: true }).eq("user_id", uid);
    console.log(gone.error ? `⚠️ the throwaway person is still there: ${gone.error.message}` : `throwaway deleted (windows left: ${left.count ?? 0})`);
  }
  if (failed) process.exitCode = 1;
  console.log(failed ? `${failed} not through` : "all through");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
