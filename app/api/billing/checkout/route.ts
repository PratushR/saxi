import { z } from "zod";
import { Checkout, Customer, dodo, dodoEnv, PLANS } from "@/lib/billing/dodo";
import { billingUser } from "@/lib/billing/gate";
import { trialDaysLeft } from "@/lib/billing/plans";
import { createAdminClient } from "@/lib/supabase/admin";
import { oops } from "@/lib/oops";

const Body = z.strictObject({ plan: z.enum(["monthly", "yearly"]) });
// A subscription in any of these states is handled in Dodo's portal (card, cancel, keep), never by a second checkout.
const OPEN = ["active", "on_hold", "past_due", "paused"];

/**
 * Settings → Plan → Monthly or Yearly: makes Dodo's hosted checkout for this person and returns its address.
 * The Dodo customer is made first and kept on the account, because webhooks are matched on it. Paying during the
 * trial takes the card now and charges when the trial ends (Dodo's trial = the days of trial left).
 */
export async function POST(request: Request) {
  const who = await billingUser();
  if (who instanceof Response) return who;
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Choose monthly or yearly" }, { status: 400 });
  const { plan } = body.data;
  const { userId, email, mode } = who;

  const db = createAdminClient();
  const [account, open, profile, withdrew] = await Promise.all([
    db.from("accounts").select("trial_ends_at, country, dodo_customer_id").eq("user_id", userId).maybeSingle(),
    db.from("entitlements").select("id").eq("user_id", userId).in("source", ["dodo", "apple"]).in("status", OPEN).limit(1),   // one plan, whoever bills it
    db.from("profiles").select("display_name").eq("user_id", userId).maybeSingle(),
    db.from("email_sends").select("key").eq("user_id", userId).like("key", "withdrawal:%").limit(2),
  ]);
  const failed = account.error ?? open.error ?? profile.error ?? withdrew.error;
  if (failed || !account.data) return oops("billing/checkout", failed ?? "no account row");
  if (open.data?.length) return Response.json({ error: "You already have a plan", manage: true }, { status: 409 });
  // Where withdrawing is the law, every new plan comes with a new 14 days and a full refund. Changing your mind once
  // and coming back is fine; after two withdrawals a third plan starts through us, not by itself (W5).
  if ((withdrew.data?.length ?? 0) >= 2) return Response.json({ error: "You've withdrawn from a plan twice. Write to hello@saxi.me and we'll sort it out." }, { status: 409 });
  if (!who.agreed) return Response.json({ error: "Agree to the Terms first: open Saxi and follow Before we start." }, { status: 403 });

  try {
    let customerId = account.data.dodo_customer_id as string | null;
    if (!customerId) {
      const made = await dodo(mode, "POST", "/customers", Customer, {
        email,
        name: profile.data?.display_name || email.split("@")[0],
        metadata: { user_id: userId },
      });
      // Two taps at once: the first one saved wins, and both checkouts use it.
      await db.from("accounts").update({ dodo_customer_id: made.customer_id }).eq("user_id", userId).is("dodo_customer_id", null);
      const saved = await db.from("accounts").select("dodo_customer_id").eq("user_id", userId).single();
      if (saved.error) throw saved.error;
      customerId = saved.data.dodo_customer_id as string;
    }
    // Dollars everywhere outside India (his call, 2026-11-16): Dodo's Adaptive Currency would otherwise charge €, £, …
    // at the day's rate plus a conversion fee. India keeps its fixed ₹ price, which Dodo applies by billing country.
    const here = request.headers.get("x-vercel-ip-country");
    const country = (account.data.country as string | null) ?? (here && /^[A-Z]{2}$/.test(here) ? here : null);
    const session = await dodo(mode, "POST", "/checkouts", Checkout, {
      product_cart: [{ product_id: dodoEnv(`PRODUCT_${plan.toUpperCase()}`, mode), quantity: 1 }],
      customer: { customer_id: customerId },
      metadata: { user_id: userId, plan },
      return_url: `${new URL(request.url).origin}/api/billing/return`,
      subscription_data: { trial_period_days: trialDaysLeft(account.data.trial_ends_at, new Date()) },
      minimal_address: true,                                   // country and postcode only: what the tax needs
      mandate_min_amount_inr_paise: PLANS[plan].inr,           // an Indian card's approval shows the plan's price, not "up to ₹15,000"
      feature_flags: { allow_currency_selection: false },
      ...(country !== "IN" && { billing_currency: "USD" }),
      ...(country && { billing_address: { country } }),
    });
    if (!session.checkout_url) throw new Error("Dodo returned no checkout address");
    return Response.json({ url: session.checkout_url });
  } catch (e) {
    console.error("billing checkout", e);
    return Response.json({ error: "Checkout didn't open. Try again in a minute." }, { status: 502 });
  }
}
