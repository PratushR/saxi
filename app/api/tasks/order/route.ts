import { z } from "zod";
import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

const Order = z.strictObject({ ids: z.array(z.uuid()).min(1).max(1000) });

/** "My order" after a drag: the siblings' ids in their new order. */
export async function POST(request: Request) {
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const parsed = Order.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Bad request" }, { status: 400 });
  const { error } = await supabase.rpc("reorder_tasks", { p_ids: parsed.data.ids });
  if (error) return oops("tasks/order", error);
  return Response.json({ ok: true });
}
