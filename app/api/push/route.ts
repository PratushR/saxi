import { z } from "zod";
import { apnsEndpoint } from "@/lib/apns";
import { isPushEndpoint } from "@/lib/push";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

const Subscribe = z.object({
  endpoint: z.url().max(2000).refine(isPushEndpoint, "This browser's reminders aren't supported yet"),
  keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }),
  device: z.string().trim().max(80).optional(),
});
// The iPhone app has no browser subscription: it sends the push token iOS gave it, and the row holds Apple's address
// for that phone with no keys (lib/apns.ts signs each send with Saxi's own key).
const FromApp = z.object({ token: z.string().max(200), device: z.string().trim().max(80).optional() }).transform((b, ctx) => {
  const endpoint = apnsEndpoint(b.token);
  if (!endpoint) { ctx.addIssue({ code: "custom", message: "That isn't an iPhone's push token" }); return z.NEVER; }
  return { endpoint, keys: {}, device: b.device };
});

/** This phone (or browser) turns reminders on: its push subscription is stored (again, if it changed). */
export async function POST(request: Request) {
  const supabase = await createClient();
  const userId = await getUserId(supabase);
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const sent: unknown = await request.json().catch(() => null);
  const body = (sent && typeof sent === "object" && "token" in sent ? FromApp : Subscribe).safeParse(sent);
  if (!body.success) return Response.json({ error: body.error.issues[0]?.message ?? "Bad request" }, { status: 400 });
  const { endpoint, keys, device } = body.data;
  // The device belongs to whoever is signed in: a row the last person here left would refuse this upsert (RLS).
  const stale = await createAdminClient().from("push_subscriptions").delete().eq("endpoint", endpoint).neq("user_id", userId);
  if (stale.error) return oops("push", stale.error);
  const { error } = await supabase.from("push_subscriptions").upsert({ endpoint, keys, device: device ?? null }, { onConflict: "endpoint" });
  if (error) return oops("push", error);
  return Response.json({ ok: true, endpoint });               // the app keeps it: it is what turning reminders off names
}

/** Reminders off on this phone: switched off by hand, or its person signed out (`signedOut`). */
export async function DELETE(request: Request) {
  const supabase = await createClient();
  const userId = await getUserId(supabase);
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const body = z.object({ endpoint: z.string().max(2000), signedOut: z.boolean().optional() }).safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Bad request" }, { status: 400 });
  const { data: gone, error } = await supabase.from("push_subscriptions").delete().eq("endpoint", body.data.endpoint).select("endpoint");
  if (error) return oops("push", error);
  // Signing out isn't choosing to have no reminders. When it takes the last device, the newest reminder counts as one
  // that reached nobody: that is what Witness goes by (lostReminder), on whichever device they sign in next.
  if (body.data.signedOut && gone.length) {
    const [{ count }, { data: newest }] = await Promise.all([
      supabase.from("push_subscriptions").select("endpoint", { count: "exact", head: true }),
      supabase.from("nudges_log").select("id").order("sent_at", { ascending: false }).limit(1).maybeSingle(),
    ]);
    if (count === 0 && newest) await createAdminClient().from("nudges_log").update({ sent: 0 }).eq("id", newest.id).eq("user_id", userId);
  }
  return Response.json({ ok: true });
}
