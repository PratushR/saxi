// Test-mode billing end to end, against the running app (DEPLOY_PLAN §3.4a step 2). Always as the test account (the
// first email in BILLING_TESTERS; made if missing), never the owner: its deliveries become the tests' fixtures.
//   npx tsx --env-file=.env tools/smoke-billing.ts checkout monthly IN   a Dodo test checkout link (plan, billing country) to pay in a browser
//   npx tsx --env-file=.env tools/smoke-billing.ts status                the account's access, plan rows and last deliveries
//   npx tsx --env-file=.env tools/smoke-billing.ts plan | cancel | keep   what Settings → Plan shows; schedule a cancel; Keep my plan (a withdrawal: tools/withdraw.ts)
//   npx tsx --env-file=.env tools/smoke-billing.ts portal                a customer portal link
//   npx tsx --env-file=.env tools/smoke-billing.ts fixtures              saves the stored deliveries to lib/billing/fixtures/
//   npx tsx --env-file=.env tools/smoke-billing.ts reset                 forgets the test account's plan rows, deliveries and Dodo customer
// APP_URL: default https://app.saxi.me
import { mkdirSync, writeFileSync } from "node:fs";
import { createAdminClient, everyUser } from "@/lib/supabase/admin";
import { ownerCookies } from "./owner-session";

const APP = (process.env.APP_URL ?? "https://app.saxi.me").replace(/\/$/, "");
const EMAIL = (process.env.BILLING_TESTERS ?? "").split(",")[0]?.trim().toLowerCase();
const db = createAdminClient();
const [cmd, ...rest] = process.argv.slice(2);

async function tester(): Promise<string> {
  if (!EMAIL) throw new Error("BILLING_TESTERS must be set in .env");
  const { data, error } = await everyUser(db);
  if (error) throw error;
  const found = data.users.find((u) => u.email?.toLowerCase() === EMAIL);
  if (found) return found.id;
  const made = await db.auth.admin.createUser({ email: EMAIL, email_confirm: true, user_metadata: { timezone: "Asia/Kolkata", full_name: "Billing Test" } });
  if (made.error) throw made.error;
  console.log(`made the test account ${EMAIL} (a 14-day trial from now)`);
  return made.data.user.id;
}

async function call(path: string, body?: unknown, method = "POST") {
  const cookie = (await ownerCookies(EMAIL)).map((c) => `${c.name}=${c.value}`).join("; ");
  const res = await fetch(APP + path, { method, headers: { cookie, "content-type": "application/json" }, ...(method === "POST" && { body: JSON.stringify(body ?? {}) }) });
  return { status: res.status, json: await res.json().catch(() => null) as Record<string, unknown> | null };
}

async function main() {
  const userId = await tester();
  if (cmd === "checkout") {
    const [plan = "monthly", country] = rest;
    if (country) await db.from("accounts").update({ country: country.toUpperCase() }).eq("user_id", userId);
    const r = await call("/api/billing/checkout", { plan });
    console.log(r.status, r.json?.url ?? r.json);
  } else if (cmd === "portal") {
    const r = await call("/api/billing/portal");
    console.log(r.status, r.json?.url ?? r.json);
  } else if (cmd === "plan") {                                 // what Settings → Plan is given
    const r = await call("/api/billing", undefined, "GET");
    console.log(r.status, JSON.stringify(r.json));
  } else if (cmd === "cancel" || cmd === "keep") {             // Cancel plan / Keep my plan
    const r = await call("/api/billing/cancel", { keep: cmd === "keep" });
    console.log(r.status, r.json);
  } else if (cmd === "status") {
    const [account, access, plans, events] = await Promise.all([
      db.from("accounts").select("trial_ends_at, country, dodo_customer_id").eq("user_id", userId).single(),
      db.rpc("access_for", { p_user: userId }),
      db.from("entitlements").select("source, subscription_id, plan, status, ends_at, renews_at, cancel_at_period_end, currency, amount, void_renews_at").eq("user_id", userId).order("created_at"),
      db.from("billing_events").select("type, received_at, processed_at, error, user_id").order("id", { ascending: false }).limit(15),
    ]);
    console.log("account", account.data);
    const a = access.data as { until: number | null; state: string };
    console.log("access", a.state, a.until ? new Date(a.until * 1000).toISOString() : "no end");
    console.table(plans.data);
    console.table((events.data ?? []).reverse().map((e) => ({ type: e.type, at: e.received_at.slice(11, 19), done: Boolean(e.processed_at), mine: e.user_id === userId, error: e.error })));
  } else if (cmd === "fixtures") {
    const { data, error } = await db.from("billing_events").select("webhook_id, type, raw, headers").eq("user_id", userId).not("raw", "is", null).order("id");
    if (error) throw error;
    mkdirSync("lib/billing/fixtures", { recursive: true });
    const seen = new Set<string>();                            // the first delivery of each type is enough
    for (const e of data ?? []) {
      if (seen.has(e.type)) continue;
      seen.add(e.type);
      writeFileSync(`lib/billing/fixtures/${e.type}.json`, JSON.stringify({ headers: e.headers, raw: e.raw }, null, 2) + "\n");
    }
    console.log(`saved one delivery each of: ${[...seen].join(", ")}`);
  } else if (cmd === "reset") {
    await db.from("entitlements").delete().eq("user_id", userId);
    await db.from("billing_events").delete().eq("user_id", userId);
    await db.from("accounts").update({ dodo_customer_id: null }).eq("user_id", userId);
    console.log("the test account has no plan rows, deliveries or Dodo customer now (Dodo's own test records stay in Dodo)");
  } else console.log("checkout <monthly|yearly> [country] · plan · cancel · keep · status · portal · fixtures · reset");
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
