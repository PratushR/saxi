import { billingUser } from "@/lib/billing/gate";
import { byLaw, withdrawUntil, type PlanRow } from "@/lib/billing/withdraw";
import { createAdminClient } from "@/lib/supabase/admin";
import { oops } from "@/lib/oops";

/**
 * What Settings → Plan shows: the trial's end, whether this person is billed in ₹, their access, and their plan (the
 * latest Dodo subscription that is still open or still has time), and until when they can withdraw by themselves. 404 for people who can't use billing yet, so the
 * section stays hidden for them.
 */
export async function GET(request: Request) {
  const who = await billingUser();
  if (who instanceof Response) return who;
  const db = createAdminClient();
  const [account, access, plans, withdrawn] = await Promise.all([
    db.from("accounts").select("trial_ends_at, country").eq("user_id", who.userId).maybeSingle(),
    db.rpc("access_for", { p_user: who.userId }),
    db.from("entitlements").select("plan, status, renews_at, ends_at, cancel_at_period_end, country, first_paid_at, last_paid_at, created_at").eq("user_id", who.userId)
      .eq("source", "dodo").order("ends_at", { ascending: false }).limit(1),
    db.from("email_sends").select("key", { count: "exact", head: true }).eq("user_id", who.userId).like("key", "withdrawal:%"),
  ]);
  const error = account.error ?? access.error ?? plans.error ?? withdrawn.error;
  if (error) return oops("billing", error);
  const latest = plans.data?.[0];
  const open = latest && (["active", "on_hold", "past_due", "paused"].includes(latest.status) || Date.parse(latest.ends_at) > Date.now());
  const here = request.headers.get("x-vercel-ip-country");      // the same rule as the checkout: the account's country, else where they are now
  return Response.json({
    trial_ends_at: account.data?.trial_ends_at ?? null,
    inr: (account.data?.country ?? here) === "IN",
    access: access.data,
    plan: open ? latest : null,
    // The button, where the law asks for one: plans billed in the EU, the EEA or the UK. Null everywhere else.
    withdraw_until: open && byLaw(latest.country) ? withdrawUntil(latest as PlanRow, Boolean(withdrawn.count), new Date()) : null,
  });
}
