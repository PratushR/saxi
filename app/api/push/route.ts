import { z } from "zod";
import { isPushEndpoint } from "@/lib/push";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

const Subscribe = z.object({
  endpoint: z.url().max(2000).refine(isPushEndpoint, "This browser's reminders aren't supported yet"),
  keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }),
  device: z.string().trim().max(80).optional(),
});

/** This phone (or browser) turns reminders on: its push subscription is stored (again, if it changed). */
export async function POST(request: Request) {
  const supabase = await createClient();
  const userId = await getUserId(supabase);
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const body = Subscribe.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: body.error.issues[0]?.message ?? "Bad request" }, { status: 400 });
  const { endpoint, keys, device } = body.data;
  // The device belongs to whoever is signed in: a row the last person here left would refuse this upsert (RLS).
  const stale = await createAdminClient().from("push_subscriptions").delete().eq("endpoint", endpoint).neq("user_id", userId);
  if (stale.error) return oops("push", stale.error);
  const { error } = await supabase.from("push_subscriptions").upsert({ endpoint, keys, device: device ?? null }, { onConflict: "endpoint" });
  if (error) return oops("push", error);
  return Response.json({ ok: true });
}

/** Reminders off on this phone. */
export async function DELETE(request: Request) {
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const body = z.object({ endpoint: z.string().max(2000) }).safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Bad request" }, { status: 400 });
  const { error } = await supabase.from("push_subscriptions").delete().eq("endpoint", body.data.endpoint);
  if (error) return oops("push", error);
  return Response.json({ ok: true });
}
