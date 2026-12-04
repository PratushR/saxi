// The security review's live check (W5, compliance/security-review-2026-11-21.md): a throwaway person signs in to the
// live app the way a browser does (the same cookies), uses the routes the review's fixes touched, tries what must be
// refused (another site's script, another person's rows, their own PC token, a bad reminder address, a private
// calendar address), links a computer, and deletes the account through the app. 36 checks; exit code 1 if one fails.
// It sends 4 real emails (welcome, "a computer was linked", two for the deletion): the person's go to a resend.dev
// test inbox, and hello@saxi.me gets one "Account deleted" record.
// Run: npx tsx --env-file=.env tools/smoke-security.ts [https://app.saxi.me]
import { createHash, randomBytes } from "node:crypto";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { TERMS_VERSION } from "@/lib/legal";
import { createAdminClient } from "@/lib/supabase/admin";

const APP = (process.argv[2] ?? "https://app.saxi.me").replace(/\/$/, "");
const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL!, ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const admin = createAdminClient();

let failed = 0;
const check = (label: string, ok: boolean, detail = "") => { if (!ok) failed++; console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  (${detail})` : ""}`); };
/** Words that would mean a database or provider message reached the caller. */
const leaks = (s: string) => /constraint|violates|relation|column|duplicate key|schema|postgres|PGRST|supabase|gemini/i.test(s);

async function main() {
  const email = `delivered+smoke-${randomBytes(4).toString("hex")}@resend.dev`;
  const made = await admin.auth.admin.createUser({ email, email_confirm: true, user_metadata: { timezone: "Asia/Kolkata", full_name: "Security smoke" } });
  if (made.error) throw made.error;
  const uid = made.data.user.id;
  console.log("throwaway", uid);

  try {
    // Sign in as the app's server would: the cookies @supabase/ssr sets.
    const jar = new Map<string, string>();
    const ssr = createServerClient(URL_, ANON, {
      cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (all) => { for (const c of all) if (c.value) jar.set(c.name, c.value); else jar.delete(c.name); } },
    });
    const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
    if (link.error) throw link.error;
    const signed = await ssr.auth.verifyOtp({ type: "email", token_hash: link.data.properties.hashed_token });
    if (signed.error) throw signed.error;
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const token = signed.data.session!.access_token;

    type Opt = { method?: string; body?: unknown; site?: string; mode?: string; bearer?: string; noCookie?: boolean };
    const call = async (path: string, o: Opt = {}) => {
      const res = await fetch(APP + path, {
        method: o.method ?? (o.body === undefined ? "GET" : "POST"),
        headers: {
          ...(o.noCookie || o.bearer ? {} : { cookie }),
          ...(o.bearer ? { authorization: `Bearer ${o.bearer}` } : {}),
          "sec-fetch-site": o.site ?? "same-origin", "sec-fetch-mode": o.mode ?? "cors",
          ...(o.body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: o.body === undefined ? undefined : JSON.stringify(o.body),
        redirect: "manual",
      });
      const text = await res.text();
      let json: Record<string, unknown> | null = null;
      try { json = JSON.parse(text); } catch { /* not JSON */ }
      return { status: res.status, json, text };
    };

    // The first "I agree" (the welcome email goes to the test inbox).
    const agree = await call("/api/consent", { body: { version: TERMS_VERSION, terms: true, ai: true, marketing: false } });
    check("I agree", agree.status === 200 && agree.json?.first === true, `${agree.status}`);

    // Ordinary use through the routes whose errors, rules and checks changed.
    const task = await call("/api/tasks", { body: { title: "zz security smoke task" } });
    const taskId = (task.json?.task as { id?: string } | undefined)?.id;
    check("a task is created", task.status === 200 && Boolean(taskId), `${task.status}`);
    const step = await call("/api/tasks", { body: { title: "zz security smoke step", parent_id: taskId } });
    check("a step under it", step.status === 200, `${step.status}`);
    const pick = await call("/api/tasks/picks", { body: { item_id: taskId, on: true } });
    check("the task is picked for today", pick.status === 200 && (pick.json?.picks as string[] | undefined)?.includes(taskId!) === true, `${pick.status}`);
    const start = await call("/api/time/start", { body: { item_id: taskId } });
    check("the timer starts on it", start.status === 200 && start.json?.already === false, `${start.status}`);
    const stop = await call("/api/time/stop", { method: "POST" });
    check("the timer stops", stop.status === 200, `${stop.status}`);
    const settings = await call("/api/settings", { method: "PATCH", body: { about: "Security smoke", stale_after_days: 10, timezone: "Europe/Berlin" } });
    check("Settings save (the allowed columns)", settings.status === 200, `${settings.status}`);
    const screen = await call("/api/activity/tracking", { body: { action: "screen-off" } });
    check("the tracking sheet saves", screen.status === 200, `${screen.status}`);
    const all = await call("/api/settings");
    check("Settings load", all.status === 200 && Boolean(all.json?.settings), `${all.status}`);
    const today = await call("/api/today");
    check("Today loads", today.status === 200, `${today.status}`);
    const aiOff = await call("/api/consent", { method: "PATCH", body: { ai: false } });
    const aiOn = await call("/api/consent", { method: "PATCH", body: { ai: true } });
    check("AI consent off and on again (they agreed)", aiOff.status === 200 && aiOn.status === 200, `${aiOff.status} ${aiOn.status}`);

    // The export: complete and theirs.
    const exp = await call("/api/export?format=json");
    const keys = Object.keys(exp.json ?? {});
    check("the export has every table", exp.status === 200 && ["settings", "consents", "account", "pc_activity", "not_in_this_file", "items", "focus"].every((k) => keys.includes(k)), `${exp.status} ${keys.length} keys`);
    const items = (exp.json?.items as { user_id: string }[] | undefined) ?? [];
    check("the export holds only their rows", items.length === 2 && items.every((i) => i.user_id === uid));
    const md = await call("/api/export?format=md");
    check("the ledger as a document", md.status === 200 && md.text.includes("zz security smoke task"), `${md.status}`);

    // What must be refused.
    const csrf = await call("/api/tasks", { body: { title: "zz from another site" }, site: "same-site", mode: "cors" });
    check("a post from another saxi.me address's script is not signed in", csrf.status === 401, `${csrf.status}`);
    const csrf2 = await call("/api/billing/checkout", { body: { plan: "monthly" }, site: "cross-site", mode: "no-cors" });
    check("... nor a checkout from another site", csrf2.status === 401, `${csrf2.status}`);
    const other = (await admin.from("user_roles").select("user_id").eq("role", "admin").limit(1)).data![0].user_id as string;
    const theirItem = (await admin.from("items").select("id").eq("user_id", other).limit(1)).data![0].id as string;   // read, never written
    const badPick = await call("/api/tasks/picks", { body: { item_id: theirItem, on: true } });
    check("picking another person's task is refused with a plain line", badPick.status >= 400 && !leaks(badPick.text), `${badPick.status} ${badPick.text.slice(0, 70)}`);
    const badPush = await call("/api/push", { body: { endpoint: "https://10.0.0.5:8443/x", keys: { p256dh: "a".repeat(40), auth: "b".repeat(16) } } });
    check("a reminder address that isn't a push service is refused", badPush.status === 400, `${badPush.status}`);
    const pushTest = await call("/api/push/test", { method: "POST" });
    check("the test reminder says nothing about servers", pushTest.status === 409 && !leaks(pushTest.text), `${pushTest.status}`);
    const cal = await call("/api/settings/calendar", { body: { address: "https://127.0.0.1/cal.ics" } });
    check("a calendar on a private address is refused in plain words", cal.status === 400 && /internet/.test(cal.text), `${cal.status}`);
    const badId = await call("/api/tasks/not-a-uuid", { method: "PATCH", body: { title: "x" } });
    check("a malformed id answers without database words", !leaks(badId.text), `${badId.status} ${badId.text.slice(0, 70)}`);

    // Straight to the database with their own login (what a script in their browser could do).
    const direct = createClient(URL_, ANON, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } });
    const pc = await direct.from("settings").update({ pc_token_hash: "a".repeat(64) }).eq("user_id", uid);
    check("writing their own PC token straight into the table is refused", Boolean(pc.error), pc.error?.message.slice(0, 50) ?? "accepted!");
    const voice = await direct.from("settings").update({ vocabulary: ["GitHub"] }).eq("user_id", uid).select("vocabulary");
    check("... while the voice profile still saves", !voice.error && voice.data?.[0]?.vocabulary?.[0] === "GitHub", voice.error?.message ?? "");
    const focus = await direct.from("focus").insert({ day: "2026-11-30", rank: 2, item_id: theirItem });
    check("a pick on another person's task straight into the table is refused", Boolean(focus.error), focus.error?.message.slice(0, 60) ?? "accepted!");
    const audio = await direct.from("entries").insert({ kind: "quick", source: "voice", status: "uploaded", audio_path: `${other}/x.webm` });
    check("a recording path in another person's folder is refused", Boolean(audio.error), audio.error?.message.slice(0, 60) ?? "accepted!");
    const repeat = await direct.rpc("next_repeat", { p_from: "2000-01-01", p_repeat: { unit: "second" }, p_today: "2026-11-27" });
    check("a repeat in seconds is refused at once", Boolean(repeat.error), repeat.error?.message.slice(0, 50) ?? "accepted!");
    const filing = await direct.from("filing_runs").insert({ plan: {}, undo: {} });
    check("writing a filing run is refused", Boolean(filing.error), filing.error?.message.slice(0, 50) ?? "accepted!");

    // Linking a computer: its token may upload, and nothing else; the account's owner hears about it by email.
    const pcToken = randomBytes(32).toString("base64url");
    const ask = await call("/api/pc/link", { body: { token_hash: createHash("sha256").update(pcToken).digest("hex"), device: "Security smoke PC", os: "windows" }, noCookie: true });
    const code = ask.json?.code as string | undefined;
    check("a computer asks to be linked", ask.status === 200 && Boolean(code), `${ask.status}`);
    const yes = await call("/api/pc/link", { method: "PUT", body: { code } });
    check("the person says yes", yes.status === 200 && yes.json?.device === "Security smoke PC", `${yes.status}`);
    const now = Date.now();
    const up = await call("/api/activity", {
      bearer: pcToken,
      body: { device: "Security smoke PC", events: [{ id: crypto.randomUUID(), app: "code.exe", title: "zz smoke", started_at: new Date(now - 60_000).toISOString(), ended_at: new Date(now - 1_000).toISOString() }] },
    });
    check("its token uploads a window", up.status === 200 && up.json?.stored === 1, `${up.status} ${up.text.slice(0, 80)}`);
    const again = await call("/api/activity", { bearer: pcToken, body: { device: "Security smoke PC", events: [] } });
    check("... and checks in", again.status === 200, `${again.status}`);
    const profile = await call("/api/voice-profile", { bearer: pcToken });
    check("but can't read the voice profile", profile.status === 401, `${profile.status}`);
    const computers = await call("/api/pc/link");
    check("the computer shows in their list", computers.status === 200 && ((computers.json?.computers as unknown[]) ?? []).length === 1, `${computers.status}`);

    // Delete the account through the app: everything goes.
    const del = await call("/api/account", { method: "DELETE", body: { confirm: "delete" } });
    check("Delete account", del.status === 200, `${del.status} ${del.text.slice(0, 80)}`);
    const left = await Promise.all(["items", "events", "time_sessions", "focus", "activity", "pc_links", "consents", "settings"]
      .map((t) => admin.from(t).select("*", { count: "exact", head: true }).eq("user_id", uid)));
    check("no rows left", left.every((r) => (r.count ?? 0) === 0), left.map((r) => r.count).join(","));
    check("no account left", !(await admin.auth.admin.getUserById(uid)).data.user);
  } finally {
    if ((await admin.auth.admin.getUserById(uid)).data.user) {
      await admin.auth.admin.deleteUser(uid);
      console.log("(throwaway removed by the cleanup)");
    }
  }
  console.log(failed ? `\n${failed} CHECK(S) DID NOT PASS` : "\nall passed");
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });
