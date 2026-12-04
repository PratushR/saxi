import { dodo, PortalSession } from "@/lib/billing/dodo";
import { billingUser } from "@/lib/billing/gate";
import { createAdminClient } from "@/lib/supabase/admin";
import { oops } from "@/lib/oops";

/** Settings → Plan → Manage billing: a link into Dodo's customer portal (card, invoices, cancel). It lasts 24 hours. */
export async function POST(request: Request) {
  const who = await billingUser();
  if (who instanceof Response) return who;
  const account = await createAdminClient().from("accounts").select("dodo_customer_id").eq("user_id", who.userId).maybeSingle();
  if (account.error) return oops("billing/portal", account.error);
  const customerId = account.data?.dodo_customer_id as string | null | undefined;
  if (!customerId) return Response.json({ error: "No plan yet" }, { status: 404 });
  try {
    const back = encodeURIComponent(`${new URL(request.url).origin}/api/billing/return`);
    const session = await dodo(who.mode, "POST", `/customers/${encodeURIComponent(customerId)}/customer-portal/session?return_url=${back}`, PortalSession);
    return Response.json({ url: session.link });
  } catch (e) {
    console.error("billing portal", e);
    return Response.json({ error: "Billing didn't open. Try again in a minute." }, { status: 502 });
  }
}
