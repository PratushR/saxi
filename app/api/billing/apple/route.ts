import { z } from "zod";
import { NoAccountError } from "@/lib/billing/apply";
import { handleAppleNotification, NotApple, readNotification } from "@/lib/billing/apple";
import { billingMode } from "@/lib/billing/dodo";
import { createAdminClient } from "@/lib/supabase/admin";
import { oops } from "@/lib/oops";

export const maxDuration = 30;

const Body = z.object({ signedPayload: z.string().min(1).max(100_000) });

/**
 * Apple's server notifications (version 2) for plans bought in the iPhone app: renewed, cancelled, a payment that
 * didn't go through, refunded. Apple's signature is the only proof of who is calling, so it is checked first; the
 * notification is stored once (`billing_events.webhook_id` = "apple:" + its id), so a repeat changes nothing; then
 * access is worked out from the subscription as Apple reports it now (lib/billing/apple.ts). 200 = done or nothing to
 * do; 500 = try again (Apple retries five times over three days, and the daily check reads every plan again).
 */
export async function POST(request: Request) {
  if (billingMode() === "off") return Response.json({ error: "Not found" }, { status: 404 });
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Not an App Store notification" }, { status: 400 });
  let read: Awaited<ReturnType<typeof readNotification>>;
  try {
    read = await readNotification(body.data.signedPayload);
  } catch (e) {
    if (e instanceof NotApple) return Response.json({ error: "Bad signature" }, { status: 401 });
    console.error("apple notification: signature check", e);
    return Response.json({ error: "Try again" }, { status: 500 });
  }
  const { env, value: n } = read;
  if (!n.notificationUUID) return Response.json({ error: "Not an App Store notification" }, { status: 400 });

  const db = createAdminClient();
  const webhookId = `apple:${n.notificationUUID}`;
  const type = `apple.${[n.notificationType, n.subtype].filter(Boolean).join(".")}`;
  // Kept without Apple's signed blobs: what happened, in which store, and when. The subscription itself is read from Apple.
  const stored = await db.from("billing_events").insert({ webhook_id: webhookId, type, payload: { environment: env, notificationUUID: n.notificationUUID, signedDate: n.signedDate ?? null } });
  if (stored.error && stored.error.code !== "23505") return oops("billing/apple", stored.error);
  if (stored.error) {                                          // seen before: done already, or cut off midway
    const before = await db.from("billing_events").select("processed_at").eq("webhook_id", webhookId).single();
    if (before.error) return oops("billing/apple", before.error);
    if (before.data.processed_at) return Response.json({ ok: true, repeat: true });
  }

  const finish = (fields: Record<string, unknown>) => db.from("billing_events").update(fields).eq("webhook_id", webhookId);
  try {
    const done = await handleAppleNotification(db, env, n);
    await finish({ processed_at: new Date().toISOString(), user_id: done.userId ?? null, error: null });
    return Response.json({ ok: true, note: done.note });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error("apple notification", type, message);
    if (e instanceof NoAccountError) {                         // nothing a retry would fix: kept, with the reason
      await finish({ processed_at: new Date().toISOString(), error: message });
      return Response.json({ ok: true, note: message });
    }
    await finish({ error: message.slice(0, 500) });
    return Response.json({ error: "Try again" }, { status: 500 });
  }
}
