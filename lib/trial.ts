// The emails around a trial's end and a plan's renewal, and the daily check of Saxi's plan rows against Dodo and
// Apple (DEPLOY_PLAN §3.4a step 4; APPLE_PLAN A3 step 8). 3 days before a trial ends: one email and, after a debrief, one line from Saxi.
// Once billing is live: also the last day, the day after, and renewal reminders.
import type { SupabaseClient } from "@supabase/supabase-js";
import { envOfRow, syncApple } from "@/lib/billing/apple";
import { syncPaidDates, syncSubscription } from "@/lib/billing/apply";
import { billingMode, billingOpen, dodo, SubscriptionList } from "@/lib/billing/dodo";
import { sendOnce } from "@/lib/billing/notify";
import { renewalEmail, sendEmail, trialEndedEmail, trialEndingEmail, trialLastDayEmail } from "@/lib/email";
import { dayStart, localDay, longDay } from "@/lib/time";

const DAY = 86_400_000;
const OPEN = ["active", "on_hold", "past_due", "paused"];

export const NOTICE_DAYS = 3;

/** The trial's end when it falls in the next 3 days; null otherwise, or without a trial clock (the owner). */
export function endingSoon(trialEndsAt: string | null | undefined, now: Date): string | null {
  if (!trialEndsAt) return null;
  const left = Date.parse(trialEndsAt) - now.getTime();
  return left > 0 && left <= NOTICE_DAYS * 86_400_000 ? trialEndsAt : null;
}

/** The tick's job: the "3 days left" email, once per trial, only for someone who has signed in. Null: nothing to do. */
export async function trialNotice(db: SupabaseClient, userId: string, now: Date) {
  const { data: a, error } = await db.from("accounts").select("trial_ends_at, trial_notice_at, country").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  const ends = endingSoon(a?.trial_ends_at, now);
  if (!a || !ends || a.trial_notice_at) return null;
  const plan = await db.from("entitlements").select("id").eq("user_id", userId).in("source", ["dodo", "apple"]).in("status", OPEN).limit(1);
  if (plan.error) throw plan.error;
  if (plan.data.length) return null;                            // they chose a plan during the trial
  const agreed = await db.from("consents").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("kind", "terms");
  if (agreed.error) throw agreed.error;
  if (!agreed.count) return null;                               // invited but never signed in: their clock hasn't started
  const [user, profile] = await Promise.all([
    db.auth.admin.getUserById(userId),
    db.from("profiles").select("display_name").eq("user_id", userId).maybeSingle(),
  ]);
  const email = user.data.user?.email;
  if (!email) return null;
  // Claimed before sending, so a slow or failed write can't send it again every 15 minutes; a failed send frees it.
  const claim = await db.from("accounts").update({ trial_notice_at: now.toISOString() }).eq("user_id", userId)
    .is("trial_notice_at", null).select("user_id").maybeSingle();
  if (claim.error) throw claim.error;
  if (!claim.data) return null;
  const m = trialEndingEmail(profile.data?.display_name ?? "", longDay(localDay(new Date(ends))), a.country === "IN", billingOpen());
  try {
    await sendEmail(email, m.subject, m.text);
  } catch (e) {
    await db.from("accounts").update({ trial_notice_at: null }).eq("user_id", userId);
    throw e;
  }
  return { sent: 1 };
}

/**
 * Billing live only. A trial without a plan: an email on its last day and one the day after it ended (not later, so
 * a trial that ran out long before go-live gets nothing out of the blue). A plan: a reminder 30 days before a yearly
 * renewal and a week before every 6th monthly one (web plans only: Apple sends its own for the plans it bills).
 * Each goes once (`email_sends`). Null: nothing was due.
 */
export async function planEmails(db: SupabaseClient, userId: string, now: Date) {
  if (!billingOpen()) return null;
  const [account, plans, agreed] = await Promise.all([
    db.from("accounts").select("trial_ends_at").eq("user_id", userId).maybeSingle(),
    db.from("entitlements").select("source, plan, status, renews_at, cancel_at_period_end, created_at").eq("user_id", userId).in("source", ["dodo", "apple"]).in("status", OPEN),
    db.from("consents").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("kind", "terms"),
  ]);
  const error = account.error ?? plans.error ?? agreed.error;
  if (error) throw error;
  if (!agreed.count) return null;                               // never signed in: their clock hasn't started
  let sent = 0;
  const trial = account.data?.trial_ends_at as string | null | undefined;
  if (trial && !plans.data?.length) {
    // Keyed by the trial's end: a trial moved by a friend's code (lib/referrals.ts) gets its emails again at the new end.
    const end = trial.slice(0, 10);
    const left = Date.parse(trial) - now.getTime();
    if (left > 0 && left <= DAY && (await sendOnce(db, userId, `trial-last:${end}`, trialLastDayEmail))) sent++;
    if (left <= 0 && left > -2 * DAY && (await sendOnce(db, userId, `trial-ended:${end}`, trialEndedEmail))) sent++;
  }
  for (const p of plans.data ?? []) {
    if (p.source !== "dodo" || p.status !== "active" || p.cancel_at_period_end || !p.renews_at) continue;
    const left = Date.parse(p.renews_at) - now.getTime();
    const yearly = p.plan === "yearly";
    const months = Math.round((Date.parse(p.renews_at) - Date.parse(p.created_at)) / (30.44 * DAY));
    const due = yearly ? left > 0 && left <= 30 * DAY : left > 0 && left <= 7 * DAY && months > 0 && months % 6 === 0;
    if (due && (await sendOnce(db, userId, `renewal:${p.renews_at.slice(0, 10)}`, (name) => renewalEmail(name, yearly, longDay(localDay(new Date(p.renews_at))))))) sent++;
  }
  return sent ? { sent } : null;
}

/**
 * Once a day for everyone who has ever opened a checkout or bought in the iPhone app: Dodo's subscriptions for their
 * customer, and their Apple ones that ended less than 60 days ago (Apple keeps trying a payment for that long), are
 * read again and written through the same path as a webhook, so a delivery that never arrived can't leave access
 * wrong for more than a day. A change it had to make is drift: hello@saxi.me hears about it. Null: neither, or
 * already done today.
 */
export async function billingCheck(db: SupabaseClient, userId: string, now: Date) {
  const mode = billingMode();
  if (mode === "off") return null;
  const account = await db.from("accounts").select("dodo_customer_id").eq("user_id", userId).maybeSingle();
  if (account.error) throw account.error;
  const customer = account.data?.dodo_customer_id as string | null | undefined;
  const apple = await db.from("entitlements").select("subscription_id, note").eq("user_id", userId).eq("source", "apple")
    .gt("ends_at", new Date(now.getTime() - 60 * DAY).toISOString());
  if (apple.error) throw apple.error;
  if (!customer && !apple.data.length) return null;
  const ran = await db.from("job_runs").select("id").eq("user_id", userId).eq("job", "billing").eq("ok", true)
    .gte("started_at", dayStart(localDay(now)).toISOString()).limit(1);
  if (ran.error) throw ran.error;
  if (ran.data.length) return null;
  const rows = async () => {
    const r = await db.from("entitlements").select("subscription_id, status, ends_at, cancel_at_period_end, first_paid_at, last_paid_at").eq("user_id", userId).in("source", ["dodo", "apple"]).order("subscription_id");
    if (r.error) throw r.error;
    return JSON.stringify(r.data);
  };
  const before = await rows();
  const list = customer ? await dodo(mode, "GET", `/subscriptions?customer_id=${encodeURIComponent(customer)}&page_size=100`, SubscriptionList) : { items: [] };
  for (const s of list.items) {
    await syncSubscription(db, mode, s.subscription_id);
    await syncPaidDates(db, mode, s.subscription_id);
  }
  for (const a of apple.data) await syncApple(db, envOfRow(a.note as string | null), a.subscription_id as string);
  const after = await rows();
  if (after !== before) {
    await sendEmail("hello@saxi.me", `${mode === "test" ? "[test] " : ""}Saxi's plan rows were out of step with Dodo or Apple`,
      `The daily check changed the rows of user ${userId} (a webhook didn't arrive or wasn't finished).\n\nBefore: ${before}\n\nAfter: ${after}`)
      .catch((e) => console.error("billing drift email", e));
  }
  return { subscriptions: list.items.length + apple.data.length, changed: after !== before };
}
