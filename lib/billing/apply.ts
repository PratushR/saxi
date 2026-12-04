// From a Dodo subscription to a person's access (docs/DEPLOY_PLAN.md §3.4a). One path for every webhook and for the
// daily check: read the subscription from Dodo as it stands now (events can arrive late or out of order), then write
// its `entitlements` row. Nothing here trusts a webhook's own copy of the subscription.
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { planCancelledEmail, sendEmail } from "@/lib/email";
import { asUser } from "@/lib/request-user";
import { localDay, longDay } from "@/lib/time";
import { ACCESS_ENDED } from "@/lib/usage";
import { dodo, Payment, PaymentList, Refund, Subscription, type DodoMode } from "./dodo";
import { sendOnce } from "./notify";

export const GRACE_MS = 3 * 86_400_000;     // India's UPI and card mandates debit up to 48–51 h after the renewal date

type Prev = { ends_at: string; void_renews_at: string | null; cancel_at_period_end?: boolean; status?: string } | null;

/**
 * The `entitlements` row for a subscription as Dodo reports it. Null = nothing to keep (a checkout that was opened,
 * never paid). `revoke`: a full refund or an opened dispute on this period; access ends now and stays ended until a
 * later period is paid. Applying the same subscription twice gives the same row.
 */
export function entitlementFrom(sub: Subscription, prev: Prev, now: Date, revoke = false) {
  const renews = new Date(sub.next_billing_date).toISOString();
  const nowIso = now.toISOString();
  const earlier = (a: string, b: string) => (Date.parse(a) <= Date.parse(b) ? a : b);
  const plus = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();

  let voidRenews = revoke ? renews : prev?.void_renews_at ?? null;
  if (voidRenews && Date.parse(renews) > Date.parse(voidRenews)) voidRenews = null;   // a later period was paid

  let ends: string;
  if (voidRenews) ends = earlier(prev?.ends_at ?? nowIso, nowIso);
  else switch (sub.status) {
    case "active": ends = sub.cancel_at_next_billing_date ? renews : plus(renews, GRACE_MS); break;
    // To the end of the paid period. After a payment that didn't go through, that end is the one already set: for
    // Indian cards and UPI Dodo's dates are a period ahead by then, and an unpaid plan must not get that period (W5).
    case "cancelled": ends = prev && ["on_hold", "past_due", "cancelled"].includes(prev.status ?? "") ? earlier(prev.ends_at, renews) : renews; break;
    case "expired":
    case "failed": ends = earlier(prev?.ends_at ?? nowIso, nowIso); break;
    case "pending": if (!prev) return null; ends = prev.ends_at; break;
    case "on_hold":
    case "past_due": {
      // The payment didn't go through: 3 days from the date it was due, never later than before. For Indian cards
      // and UPI, Dodo moves the dates a period ahead when a renewal starts, 48 h before the bank debits (seen in test
      // mode 2026-11-16), so the unpaid date is then the "previous" one.
      const due = Date.parse(renews) > now.getTime() ? new Date(sub.previous_billing_date).toISOString() : renews;
      ends = prev ? earlier(prev.ends_at, plus(due, GRACE_MS)) : plus(due, GRACE_MS);
      break;
    }
    default: ends = prev?.ends_at ?? plus(renews, GRACE_MS);   // paused, or a status Dodo adds later: unchanged
  }
  return {
    source: "dodo" as const,
    subscription_id: sub.subscription_id,
    plan: sub.payment_frequency_interval === "Year" ? "yearly" as const : "monthly" as const,
    status: sub.status,
    ends_at: ends,
    renews_at: renews,
    cancel_at_period_end: sub.cancel_at_next_billing_date,
    currency: sub.currency,
    amount: sub.recurring_pre_tax_amount,
    void_renews_at: voidRenews,
    country: /^[A-Za-z]{2}$/.test(sub.billing.country) ? sub.billing.country.toUpperCase() : null,
  };
}

/**
 * Which cancellation a change to a subscription's row is, if any. Dodo's portal offers both: "Cancel on next billing
 * date" (`scheduled`: Keep my plan undoes it) and "Cancel Now" (`now`: the subscription ends at once and the days
 * already paid for stay). Null: no cancel, one already told, or an end that came with a refund or dispute.
 */
export function cancelKind(row: { status: string; cancel_at_period_end: boolean; void_renews_at: string | null; ends_at: string }, prev: Prev, now: Date): "scheduled" | "now" | null {
  if (row.status === "active" && row.cancel_at_period_end && !prev?.cancel_at_period_end) return "scheduled";
  if (row.status === "cancelled" && prev && prev.status !== "cancelled" && !prev.cancel_at_period_end && !row.void_renews_at && Date.parse(row.ends_at) > now.getTime()) return "now";
  return null;
}

/** Thrown when Dodo's customer isn't on any account: nothing to retry, the event is kept with this as its error. */
export class NoAccountError extends Error {}

/** Access is back: recordings that waited for a plan go to the tick again (lib/usage.ts AccessEndedError). Never throws. */
export async function requeueWaiting(db: SupabaseClient, userId: string) {
  const waiting = await db.from("entries").update({ status: "uploaded", attempts: 0, error: null })
    .eq("user_id", userId).eq("status", "failed").eq("error", ACCESS_ENDED);
  if (waiting.error) console.error("waiting recordings not requeued", waiting.error.message);
}

/** Reads one subscription from Dodo and writes its row. Returns whose it is. */
export async function syncSubscription(db: SupabaseClient, mode: DodoMode, subscriptionId: string, revoke = false) {
  const sub = await dodo(mode, "GET", `/subscriptions/${encodeURIComponent(subscriptionId)}`, Subscription);
  const account = await db.from("accounts").select("user_id").eq("dodo_customer_id", sub.customer.customer_id).maybeSingle();
  if (account.error) throw account.error;
  if (!account.data) throw new NoAccountError(`no account for Dodo customer ${sub.customer.customer_id}`);
  const userId = account.data.user_id as string;
  const prev = await db.from("entitlements").select("ends_at, void_renews_at, cancel_at_period_end, status").eq("subscription_id", sub.subscription_id).maybeSingle();
  if (prev.error) throw prev.error;
  const row = entitlementFrom(sub, prev.data as Prev, new Date(), revoke);
  if (row) {
    const { error } = await db.from("entitlements").upsert({ ...row, user_id: userId, updated_at: new Date().toISOString() }, { onConflict: "subscription_id" });
    if (error) throw error;
    if (Date.parse(row.ends_at) > Date.now()) await requeueWaiting(db, userId);
    // A cancel made in Dodo's portal (or here, or in its dashboard): one email, the record of it. In their zone
    // (asUser) for the date. A plan ended by a withdrawal has its own email (lib/billing/withdraw.ts notes it first).
    let cancel = cancelKind(row, prev.data as Prev, new Date());
    if (cancel === "now") {
      const withdrawn = await db.from("email_sends").select("key").eq("user_id", userId).eq("key", `withdrawal:${row.subscription_id}`).maybeSingle();
      if (withdrawn.error) throw withdrawn.error;
      if (withdrawn.data) cancel = null;
    }
    if (cancel) {
      const keep = cancel === "scheduled";
      await asUser(userId, () => sendOnce(db, userId, `cancel:${row.subscription_id}:${row.renews_at.slice(0, 10)}`,
        (name) => planCancelledEmail(name, longDay(localDay(new Date(row.ends_at))), keep))).catch((e) => console.error("cancellation email", e));
    }
  }
  return { userId, status: sub.status, ends_at: row?.ends_at ?? null };
}

/** When this subscription was first and last really charged (above zero), read from Dodo: heals a `payment.succeeded` that never arrived. */
export async function syncPaidDates(db: SupabaseClient, mode: DodoMode, subscriptionId: string) {
  const list = await dodo(mode, "GET", `/payments?subscription_id=${encodeURIComponent(subscriptionId)}&page_size=100`, PaymentList);
  const paid = list.items.filter((p) => p.status === "succeeded" && p.total_amount > 0).map((p) => new Date(p.created_at).toISOString()).sort();
  if (!paid.length) return;
  const { error } = await db.from("entitlements").update({ first_paid_at: paid[0], last_paid_at: paid[paid.length - 1] }).eq("subscription_id", subscriptionId);
  if (error) throw error;
}

const About = z.object({
  subscription_id: z.string().nullish(), payment_id: z.string().nullish(), is_partial: z.boolean().nullish(),
  total_amount: z.number().nullish(), created_at: z.string().nullish(),
});

/** Tells Pratush about money moving the wrong way. Never blocks or fails the webhook. */
export function flag(mode: DodoMode, type: string, lines: string[]) {
  return sendEmail("hello@saxi.me", `${mode === "test" ? "[test] " : ""}Dodo: ${type}`, lines.join("\n"), undefined, true).catch((e) => console.error("billing flag email", e));
}

/**
 * A payment that went through on a plan its person had already withdrawn from. An Indian card or UPI debit sits with
 * the bank for up to 48 h, so one can be on its way at that moment (the withdrawal found nothing to refund yet). It
 * is given back here; when Dodo doesn't take the refund (its balance must cover it), hello@saxi.me sends it by hand.
 * Null: no withdrawal on this subscription, or this payment already has its refund.
 */
export async function refundIfWithdrawn(db: SupabaseClient, mode: DodoMode, userId: string, subscriptionId: string, paymentId: string): Promise<string | null> {
  const noted = await db.from("email_sends").select("sent_at").eq("user_id", userId).eq("key", `withdrawal:${subscriptionId}`).maybeSingle();
  if (noted.error) throw noted.error;
  if (!noted.data) return null;
  const payment = await dodo(mode, "GET", `/payments/${encodeURIComponent(paymentId)}`, Payment);
  if (payment.refunds?.some((r) => r.status !== "failed")) return null;
  const amount = `${payment.currency} ${(payment.total_amount / 100).toFixed(2)}`;
  const about = `${payment.customer.email} withdrew on ${noted.data.sent_at}; payment ${paymentId} (${amount}) went through after that.`;
  try {
    await dodo(mode, "POST", "/refunds", Refund, { payment_id: paymentId, reason: "Charged after a withdrawal (Settings → Plan)" });
  } catch (e) {
    await flag(mode, `refund to send by hand: ${amount}`, [about, "Dodo didn't take the refund:", e instanceof Error ? e.message : String(e),
      "Dodo pays refunds from the balance: wait until it covers this, then refund in Dodo → Transactions, or email support@dodopayments.com with the payment id. It is owed within 14 days of the withdrawal. Write to them when it has gone out."]);
    return "paid after a withdrawal: refund to send by hand";
  }
  await flag(mode, `refunded a payment made after a withdrawal: ${amount}`, [about, "It was refunded in full by itself. Write to them: they saw a charge after withdrawing."]);
  return "paid after a withdrawal: refunded";
}

/** One stored webhook → access. Returns whose it was (if anyone's) and a short note for the event's row. */
export async function handleEvent(db: SupabaseClient, mode: DodoMode, type: string, data: unknown): Promise<{ userId?: string; note?: string }> {
  const d = About.parse(data);
  if (type.startsWith("subscription.") || type.startsWith("payment.")) {
    if (!d.subscription_id) return { note: "not a subscription payment" };
    const done = await syncSubscription(db, mode, d.subscription_id);
    if (type === "payment.succeeded" && d.total_amount && d.created_at) {     // a real charge (a trial's start is 0): the 14 days to withdraw run from it
      const paid = new Date(d.created_at).toISOString();
      const a = await db.from("entitlements").update({ first_paid_at: paid }).eq("subscription_id", d.subscription_id).is("first_paid_at", null);
      const b = await db.from("entitlements").update({ last_paid_at: paid }).eq("subscription_id", d.subscription_id).or(`last_paid_at.is.null,last_paid_at.lt.${paid}`);
      if (a.error ?? b.error) throw a.error ?? b.error;
      const late = d.payment_id ? await refundIfWithdrawn(db, mode, done.userId, d.subscription_id, d.payment_id) : null;
      if (late) return { userId: done.userId, note: late };
    }
    return { userId: done.userId, note: `${done.status} until ${done.ends_at ?? "-"}` };
  }
  if (type.startsWith("refund.") || type.startsWith("dispute.")) {
    if (!d.payment_id) return { note: "no payment id" };
    const payment = await dodo(mode, "GET", `/payments/${encodeURIComponent(d.payment_id)}`, Payment);
    const ends = (type === "refund.succeeded" && !d.is_partial) || type === "dispute.opened";
    const done = ends && payment.subscription_id ? await syncSubscription(db, mode, payment.subscription_id, true) : null;
    await flag(mode, type, [
      `${payment.customer.email} · payment ${payment.payment_id} · ${payment.currency} ${(payment.total_amount / 100).toFixed(2)}`,
      done ? "Their access has ended (it comes back by itself when a later period is paid)." : "Access was not changed.",
      "Details: Dodo dashboard → Transactions.",
    ]);
    return { userId: done?.userId, note: done ? `access ended ${done.ends_at}` : "flagged only" };
  }
  return { note: "ignored" };
}
