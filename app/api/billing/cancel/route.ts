import { z } from "zod";
import { syncSubscription } from "@/lib/billing/apply";
import { dodo, Subscription } from "@/lib/billing/dodo";
import { billingUser } from "@/lib/billing/gate";
import { createAdminClient } from "@/lib/supabase/admin";
import { oops } from "@/lib/oops";

const Body = z.strictObject({ keep: z.boolean() });

/**
 * Settings → Plan → Cancel plan (keep: false) or Keep my plan (keep: true). A cancel takes effect at the end of the
 * paid period: nothing more is charged and access stays until then. Either way Saxi's row is written straight away
 * from Dodo's answer, without waiting for the webhook.
 */
export async function POST(request: Request) {
  const who = await billingUser();
  if (who instanceof Response) return who;
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Bad request" }, { status: 400 });
  const db = createAdminClient();
  const row = await db.from("entitlements").select("subscription_id").eq("user_id", who.userId).eq("source", "dodo")
    .in("status", ["active", "on_hold", "past_due"]).order("ends_at", { ascending: false }).limit(1).maybeSingle();
  if (row.error) return oops("billing/cancel", row.error);
  if (!row.data) return Response.json({ error: "No plan to change" }, { status: 404 });
  try {
    const id = row.data.subscription_id as string;
    await dodo(who.mode, "PATCH", `/subscriptions/${encodeURIComponent(id)}`, Subscription, { cancel_at_next_billing_date: !body.data.keep });
    await syncSubscription(db, who.mode, id);
    return Response.json({ ok: true });
  } catch (e) {
    console.error("billing cancel", e);
    return Response.json({ error: "That didn't go through. Try again in a minute." }, { status: 502 });
  }
}
