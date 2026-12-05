import { z } from "zod";
import { APPLE_PRODUCTS, NotApple, OtherAccount, readTransaction, syncApple } from "@/lib/billing/apple";
import { billingUser } from "@/lib/billing/gate";
import { createAdminClient } from "@/lib/supabase/admin";

export const maxDuration = 30;

// What the phone holds for this app: one subscription, sometimes a second from an earlier Apple account.
const Body = z.strictObject({ transactions: z.array(z.string().min(1).max(20_000)).min(1).max(5) });

/**
 * The iPhone app, right after a purchase, on "Restore purchases", and when Settings → Plan opens with a subscription
 * on the phone: it hands over the transactions as Apple signed them. Each one's signature is checked, then its
 * subscription is read from Apple and written as this person's plan (lib/billing/apple.ts). Apple's own notification
 * of the same purchase arrives too; whichever comes first writes the row, the other changes nothing.
 * `plan`: this account now has one. `other`: the phone's subscription belongs to another Saxi account.
 */
export async function POST(request: Request) {
  const who = await billingUser();
  if (who instanceof Response) return who;
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Nothing to restore" }, { status: 400 });

  const db = createAdminClient();
  let plan = false, other = false;
  try {
    for (const jws of body.data.transactions) {
      const { env, value: tx } = await readTransaction(jws);
      if (!tx.originalTransactionId || !APPLE_PRODUCTS[tx.productId ?? ""]) continue;
      try {
        const done = await syncApple(db, env, tx.originalTransactionId, who.userId);
        if (done && Date.parse(done.ends_at) > Date.now()) plan = true;
      } catch (e) {
        if (!(e instanceof OtherAccount)) throw e;
        other = true;
      }
    }
  } catch (e) {
    if (e instanceof NotApple) return Response.json({ error: "Apple couldn't confirm that purchase." }, { status: 400 });
    console.error("billing apple claim", e);
    return Response.json({ error: "That didn't go through. If you were charged, your plan shows up here within a few minutes." }, { status: 502 });
  }
  return Response.json({ ok: true, plan, other });
}
