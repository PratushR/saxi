// Withdrawing from a plan (saxi.me/refund; DEPLOY_PLAN §3.4a decision 2): 14 days from the first payment to change
// your mind, for everyone. It is the law in the EU, the EEA and the UK; elsewhere it's a courtesy, once per person.
// The UK also has it for 14 days after a yearly renewal. Country = the subscription's billing country.
// Where it is the law (byLaw), Settings → Plan shows "Withdraw from contract here" and the person does it themselves:
// the EU asks for that button (Consumer Rights Directive Art. 11a, from 19 June 2026). Everyone else asks by email
// (Contact support, his call 2026-11-17) and it is carried out with tools/withdraw.ts.
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendEmail, withdrawalEmail } from "@/lib/email";
import { syncSubscription } from "./apply";
import { dodo, Payment, PaymentList, Refund, Subscription, type DodoMode } from "./dodo";
import { person } from "./notify";

export const WITHDRAW_MS = 14 * 86_400_000;
const BY_LAW = new Set("AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO GB".split(" "));
const OPEN = ["active", "on_hold", "past_due"];

/** The EU, the EEA and the UK: withdrawing is a legal right there, and the app offers the button itself. */
export const byLaw = (country: string | null | undefined) => Boolean(country && BY_LAW.has(country));

export type PlanRow = { plan: string | null; status: string; country: string | null; first_paid_at: string | null; last_paid_at: string | null; created_at: string };

/** Until when this subscription can be withdrawn from (ISO), or null. `usedBefore`: this person has withdrawn once already. */
export function withdrawUntil(row: PlanRow, usedBefore: boolean, now: Date): string | null {
  if (!OPEN.includes(row.status)) return null;
  if (usedBefore && !byLaw(row.country)) return null;
  const window = (from: string) => {
    const end = Date.parse(from) + WITHDRAW_MS;
    return end > now.getTime() ? new Date(end).toISOString() : null;
  };
  if (!row.first_paid_at) return window(row.created_at);       // the card was taken during the trial; nothing charged yet
  return window(row.first_paid_at) ?? (row.country === "GB" && row.plan === "yearly" && row.last_paid_at ? window(row.last_paid_at) : null);
}

export class NotWithdrawable extends Error {}

/**
 * Withdraws (`button`: the person pressed it themselves in Settings → Plan, which only by-law countries may): notes the moment it was received (`now`: when their email arrived; the legal fact, and what the
 * acknowledgement states), refunds the payment the
 * window belongs to, cancels the subscription now and ends access. Dodo pays refunds from the balance and refuses
 * one the balance can't cover: the plan still ends, the person is told the refund is on its way, and hello@saxi.me
 * is told to send it by hand.
 */
export async function withdraw(db: SupabaseClient, mode: DodoMode, userId: string, now = new Date(), button = false): Promise<{ refunded: boolean; owed: boolean }> {
  const [plan, before] = await Promise.all([
    db.from("entitlements").select("subscription_id, plan, status, country, first_paid_at, last_paid_at, created_at").eq("user_id", userId)
      .eq("source", "dodo").in("status", OPEN).order("ends_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("email_sends").select("key").eq("user_id", userId).like("key", "withdrawal:%"),
  ]);
  if (plan.error) throw plan.error;
  if (before.error) throw before.error;
  if (!plan.data) throw new NotWithdrawable();
  if (button && !byLaw(plan.data.country)) throw new NotWithdrawable();     // the button is for the EU, the EEA and the UK
  const id = plan.data.subscription_id as string;
  if (!withdrawUntil(plan.data as PlanRow, Boolean(before.data?.length), now)) throw new NotWithdrawable();
  // Noted before anything else: the record that this person withdrew, and when (also what "once per person" reads).
  const noted = await db.from("email_sends").insert({ user_id: userId, key: `withdrawal:${id}`, sent_at: now.toISOString() });
  if (noted.error && noted.error.code !== "23505") throw noted.error;

  // The payment to give back: the latest one above zero made in the last 14 days (the first payment, or a UK yearly renewal).
  // One still with the bank (`processing`: Indian cards and UPI take up to 48 h) can't be refunded yet; if it goes
  // through after this, the webhook gives it back (apply.ts refundIfWithdrawn), and the email says so.
  const payments = await dodo(mode, "GET", `/payments?subscription_id=${encodeURIComponent(id)}&page_size=100`, PaymentList);
  const recent = payments.items
    .filter((p) => p.total_amount > 0 && Date.parse(p.created_at) + WITHDRAW_MS > now.getTime())
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const paid = recent.find((p) => p.status === "succeeded");
  const pending = recent.find((p) => p.status === "processing");
  const money = (p: { currency: string; total_amount: number }) => `${p.currency} ${(p.total_amount / 100).toFixed(2)}`;

  let refunded = false;
  let problem = "";
  if (paid) {
    try {
      // Two presses at once, or a second try after one that was cut off: a payment that has its refund isn't refunded again (W5).
      const now_ = await dodo(mode, "GET", `/payments/${encodeURIComponent(paid.payment_id)}`, Payment);
      if (!now_.refunds?.some((r) => r.status !== "failed")) {
        await dodo(mode, "POST", "/refunds", Refund, { payment_id: paid.payment_id, reason: "Withdrawal within 14 days (Settings → Plan)" });
      }
      refunded = true;
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e);
    }
  }
  await dodo(mode, "PATCH", `/subscriptions/${encodeURIComponent(id)}`, Subscription, { status: "cancelled" });
  await syncSubscription(db, mode, id, true);

  const amount = paid ? money(paid) : null;
  await person(db, userId).then((who) => {
    const m = withdrawalEmail(who.name, now, amount, refunded, pending ? money(pending) : null);
    return sendEmail(who.email, m.subject, m.text, undefined, true);
  }).catch((e) => console.error("withdrawal email", e));
  if (problem) {
    await sendEmail("hello@saxi.me", `${mode === "test" ? "[test] " : ""}Refund to send by hand: ${amount}`, [
      `A withdrawal was received at ${now.toISOString()} and the plan was ended, but Dodo didn't take the refund:`,
      problem,
      `Payment ${paid!.payment_id}, subscription ${id}.`,
      "Dodo pays refunds from the balance: wait until it covers this, then refund in Dodo → Transactions, or email support@dodopayments.com with the payment id. It is owed within 14 days.",
    ].join("\n"), undefined, true).catch((e) => console.error("refund flag email", e));
  }
  return { refunded, owed: Boolean(paid) && !refunded };
}
