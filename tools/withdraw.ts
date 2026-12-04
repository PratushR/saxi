// A withdrawal asked for by email (Settings → Plan → Contact support writes to hello@saxi.me; there is no button in
// the app, his call 2026-11-17). Carries it out with lib/billing/withdraw.ts: notes when it was received, refunds the
// latest payment of the last 14 days, ends the plan now and emails the person the date and time. If Dodo doesn't take
// the refund (its balance), hello@saxi.me gets "Refund to send by hand" (workflows/billing.md §3).
//   npx tsx --env-file=.env tools/withdraw.ts <email>                                their plan, and until when they can withdraw
//   npx tsx --env-file=.env tools/withdraw.ts <email> --send [--received=<ISO time>]  do it; --received: when their email arrived (default now)
// The Dodo account is the one BILLING_MODE in .env names (test → test; pilot, live → live).
import { billingMode } from "@/lib/billing/dodo";
import { NotWithdrawable, withdraw, withdrawUntil, type PlanRow } from "@/lib/billing/withdraw";
import { createAdminClient, everyUser } from "@/lib/supabase/admin";

const db = createAdminClient();
const email = process.argv.slice(2).find((a) => !a.startsWith("--"))?.toLowerCase();
const send = process.argv.includes("--send");
const receivedArg = process.argv.find((a) => a.startsWith("--received="))?.slice(11);

async function main() {
  const mode = billingMode();
  if (mode === "off") throw new Error("BILLING_MODE in .env is off");
  if (!email) throw new Error("whose? tools/withdraw.ts <email> [--send] [--received=2026-11-20T09:30:00Z]");
  const received = receivedArg ? new Date(receivedArg) : new Date();
  if (Number.isNaN(received.getTime()) || received.getTime() > Date.now()) throw new Error("--received must be a time that has passed, like 2026-11-20T09:30:00Z");
  const { data, error } = await everyUser(db);
  if (error) throw error;
  const user = data.users.find((u) => u.email?.toLowerCase() === email);
  if (!user) throw new Error(`no account for ${email}`);
  const [plans, before] = await Promise.all([
    db.from("entitlements").select("subscription_id, plan, status, country, first_paid_at, last_paid_at, created_at, ends_at").eq("user_id", user.id)
      .eq("source", "dodo").order("ends_at", { ascending: false }).limit(1),
    db.from("email_sends").select("key, sent_at").eq("user_id", user.id).like("key", "withdrawal:%"),
  ]);
  if (plans.error ?? before.error) throw plans.error ?? before.error;
  const p = plans.data?.[0];
  if (!p) return console.log(`${email} has no plan (Dodo ${mode}).`);
  const until = withdrawUntil(p as PlanRow, Boolean(before.data?.length), received);
  console.log(`${email} · Dodo ${mode} · ${p.plan} · ${p.status} · country ${p.country ?? "?"} · first paid ${p.first_paid_at?.slice(0, 16) ?? "nothing yet"} · last paid ${p.last_paid_at?.slice(0, 16) ?? "-"}`);
  if (before.data?.length) console.log(`has withdrawn before: ${before.data.map((b) => b.sent_at.slice(0, 16)).join(", ")}`);
  if (!until) return console.log("Outside the rules (14 days from the first payment; once per person outside the EU and UK; the plan must be running). To refund anyway: Dodo → Transactions → the payment → Initiate Refund, then cancel the subscription there.");
  console.log(`can withdraw until ${until.slice(0, 16)} UTC${send ? "" : `\nAdd --send: refunds the latest payment, ends the plan now, emails them (received ${received.toISOString().slice(0, 16)} UTC).`}`);
  if (!send) return;
  try {
    const done = await withdraw(db, mode, user.id, received);
    console.log(done.refunded ? "Done: refunded, plan ended, they were emailed." : done.owed ? "Plan ended and they were emailed, but Dodo didn't take the refund: see \"Refund to send by hand\" at hello@saxi.me (workflows/billing.md §3)." : "Done: nothing had been charged; plan ended, they were emailed.");
  } catch (e) {
    if (e instanceof NotWithdrawable) return console.log("Not withdrawable any more (the plan changed a moment ago). Run again without --send.");
    throw e;
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
