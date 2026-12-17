import { handleEvent, NoAccountError } from "@/lib/billing/apply";
import { anotherBrand, billingMode, dodoEnv, verifyWebhook, WebhookEvent } from "@/lib/billing/dodo";
import { createAdminClient } from "@/lib/supabase/admin";
import { oops } from "@/lib/oops";

export const maxDuration = 30;                                 // Dodo waits 30 s for an answer, then retries (8 times over ~27 h)

/**
 * Dodo's webhook. The signature is checked on the body exactly as it arrived; the delivery is stored once
 * (`billing_events.webhook_id`), so a repeat changes nothing; then access is worked out from Dodo's current state
 * (lib/billing/apply.ts). 200 = done or nothing to do; 500 = try again (Dodo retries, and a stored delivery that
 * wasn't finished is picked up again).
 */
export async function POST(request: Request) {
  const mode = billingMode();
  if (mode === "off") return Response.json({ error: "Not found" }, { status: 404 });
  const raw = await request.text();
  const headers = {
    id: request.headers.get("webhook-id"),
    timestamp: request.headers.get("webhook-timestamp"),
    signature: request.headers.get("webhook-signature"),
  };
  if (!verifyWebhook(raw, headers, dodoEnv("WEBHOOK_SECRET", mode))) return Response.json({ error: "Bad signature" }, { status: 401 });
  let json: unknown = null;
  try { json = JSON.parse(raw); } catch { /* refused below */ }
  const event = WebhookEvent.safeParse(json);
  if (!event.success) return Response.json({ error: "Not a Dodo event" }, { status: 400 });
  if (anotherBrand(event.data)) return Response.json({ ok: true, note: "another brand" });   // not Saxi's customer: nothing of it is kept here

  const db = createAdminClient();
  const webhookId = headers.id!;
  const stored = await db.from("billing_events")
    .insert({ webhook_id: webhookId, type: event.data.type, payload: event.data, ...(process.env.BILLING_MODE === "test" && { raw, headers }) });
  if (stored.error && stored.error.code !== "23505") return oops("billing/dodo", stored.error);
  if (stored.error) {                                          // seen before: done already, or cut off midway
    const before = await db.from("billing_events").select("processed_at").eq("webhook_id", webhookId).single();
    if (before.error) return oops("billing/dodo", before.error);
    if (before.data.processed_at) return Response.json({ ok: true, repeat: true });
  }

  const finish = (fields: Record<string, unknown>) => db.from("billing_events").update(fields).eq("webhook_id", webhookId);
  try {
    const done = await handleEvent(db, mode, event.data.type, event.data.data);
    await finish({ processed_at: new Date().toISOString(), user_id: done.userId ?? null, error: null });
    return Response.json({ ok: true, note: done.note });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error("billing webhook", event.data.type, message);
    if (e instanceof NoAccountError) {                         // nothing a retry would fix: kept, with the reason
      await finish({ processed_at: new Date().toISOString(), error: message });
      return Response.json({ ok: true, note: message });
    }
    await finish({ error: message.slice(0, 500) });
    return Response.json({ error: "Try again" }, { status: 500 });
  }
}
