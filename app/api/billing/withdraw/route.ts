import { billingUser } from "@/lib/billing/gate";
import { NotWithdrawable, withdraw } from "@/lib/billing/withdraw";
import { createAdminClient } from "@/lib/supabase/admin";

export const maxDuration = 30;

/**
 * Settings → Plan → "Withdraw from contract here" → "Confirm withdrawal", for plans billed in the EU, the EEA or the
 * UK (everyone else writes to support): the plan ends now and what was paid for it is refunded
 * (lib/billing/withdraw.ts). `owed`: a payment is due back but Dodo didn't take the refund straight away, so it is
 * sent by hand; the person is told either way, by email, with the date and time this was received.
 */
export async function POST() {
  const who = await billingUser();
  if (who instanceof Response) return who;
  try {
    const done = await withdraw(createAdminClient(), who.mode, who.userId, new Date(), true);
    return Response.json({ ok: true, ...done });
  } catch (e) {
    if (e instanceof NotWithdrawable) return Response.json({ error: "That isn't open here any more. Write to hello@saxi.me and we'll sort it out." }, { status: 409 });
    console.error("billing withdraw", e);
    return Response.json({ error: "That didn't go through. Try again in a minute, or email hello@saxi.me." }, { status: 502 });
  }
}
