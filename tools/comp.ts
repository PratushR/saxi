// Free time by hand (DEPLOY_PLAN §3.4a): for one person, or for everyone whose trial has no plan behind it (if
// go-live slips, or as a thank-you). It adds an `entitlements` row (source comp) that runs from the end of the time
// they already have, and emails them. Nothing changes without --send.
//   npx tsx --env-file=.env tools/comp.ts                                  everyone with an end date: who, why, until when
//   npx tsx --env-file=.env tools/comp.ts <email> <days> ["why"] [--send]  one person
//   npx tsx --env-file=.env tools/comp.ts --trials <days> ["why"] [--send] everyone in a trial or free time, signed in, without a plan
import { requeueWaiting } from "@/lib/billing/apply";
import { person } from "@/lib/billing/notify";
import type { Access } from "@/lib/billing/plans";
import { compEmail, sendEmail } from "@/lib/email";
import { asUser } from "@/lib/request-user";
import { createAdminClient, everyUser } from "@/lib/supabase/admin";
import { localDay, longDay } from "@/lib/time";

const db = createAdminClient();
const args = process.argv.slice(2).filter((a) => a !== "--send");
const send = process.argv.includes("--send");
const DAY = 86_400_000;

async function everyone() {
  const [users, accounts, plans, agreed] = await Promise.all([
    everyUser(db),
    db.from("accounts").select("user_id, trial_ends_at"),
    db.from("entitlements").select("user_id").eq("source", "dodo").in("status", ["active", "on_hold", "past_due", "paused"]),
    db.from("consents").select("user_id").eq("kind", "terms"),
  ]);
  const error = users.error ?? accounts.error ?? plans.error ?? agreed.error;
  if (error) throw error;
  const paying = new Set((plans.data ?? []).map((r) => r.user_id as string));
  const signedIn = new Set((agreed.data ?? []).map((r) => r.user_id as string));
  const out = [];
  for (const a of accounts.data ?? []) {
    if (!a.trial_ends_at) continue;                              // no end date (the owner)
    const access = (await db.rpc("access_for", { p_user: a.user_id })).data as Access;
    const email = users.data.users.find((u) => u.id === a.user_id)?.email ?? "?";
    out.push({ id: a.user_id as string, email, access, paying: paying.has(a.user_id), signedIn: signedIn.has(a.user_id) });
  }
  return out;
}

async function give(p: { id: string; email: string; access: Access }, days: number, why: string) {
  const from = Math.max(Date.now(), (p.access.until ?? 0) * 1000);
  const until = new Date(from + days * DAY);
  const day = await asUser(p.id, async () => longDay(localDay(until)));    // in their zone
  console.log(`${send ? "" : "would give "}${p.email}: ${days} days, until ${day} (${p.access.state} ${p.access.until ? `ends ${new Date(p.access.until * 1000).toISOString().slice(0, 10)}` : ""})`);
  if (!send) return;
  const { error } = await db.from("entitlements").insert({ user_id: p.id, source: "comp", ends_at: until.toISOString(), note: why.slice(0, 300) || null });
  if (error) throw error;
  if ((p.access.until ?? 0) * 1000 <= Date.now()) await requeueWaiting(db, p.id);   // access is back: what waited is read
  const who = await person(db, p.id);
  const m = compEmail(who.name, days, day, why);
  await sendEmail(who.email, m.subject, m.text);
}

async function main() {
  const all = await everyone();
  if (!args.length) {
    for (const p of all) console.log(`${p.email.padEnd(34)} ${p.access.state.padEnd(6)} ${p.access.until ? new Date(p.access.until * 1000).toISOString().slice(0, 16) : "-"}${p.paying ? " · has a plan" : ""}${p.signedIn ? "" : " · never signed in"}`);
    return;
  }
  const trials = args[0] === "--trials";
  const days = Number(args[1]);
  const why = args[2] ?? "";
  if (!Number.isInteger(days) || days < 1 || days > 366) throw new Error("days must be a whole number from 1 to 366");
  const who = trials
    ? all.filter((p) => p.signedIn && !p.paying && (p.access.state === "trial" || p.access.state === "comp"))
    : all.filter((p) => p.email.toLowerCase() === args[0].toLowerCase());
  if (!who.length) throw new Error(trials ? "nobody is in a trial without a plan" : `no account with a trial clock for ${args[0]}`);
  for (const p of who) await give(p, days, why);
  if (!send) console.log(`\n${who.length} ${who.length === 1 ? "person" : "people"}. Add --send to do it and email them.`);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
