import { z } from "zod";
import { createClient, getUserId } from "@/lib/supabase/server";
import { localDay } from "@/lib/time";
import { oops } from "@/lib/oops";

const Pick = z.strictObject({ item_id: z.uuid(), on: z.boolean() });

/**
 * "Pick for today": today's picks are the focus table's rows for the local day (rank 1-3), the same 3 a debrief's
 * "tomorrow I'll do…" sets. Picking takes the first free rank; a fourth is refused. Returns the picks in rank order.
 */
export async function POST(request: Request) {
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const parsed = Pick.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Bad request" }, { status: 400 });
  const { item_id, on } = parsed.data;
  const day = localDay();
  const read = () => supabase.from("focus").select("item_id, rank").eq("day", day).order("rank");

  const { data: picks, error } = await read();
  if (error) return oops("tasks/picks", error);
  if (on && !picks.some((p) => p.item_id === item_id)) {
    const rank = [1, 2, 3].find((r) => !picks.some((p) => p.rank === r));
    if (!rank) return Response.json({ error: "Today already has 3 picks. Unpick one first." }, { status: 409 });
    const { error: insert } = await supabase.from("focus").insert({ day, rank, item_id });
    if (insert) return oops("tasks/picks", insert);
  }
  if (!on) {
    const { error: remove } = await supabase.from("focus").delete().eq("day", day).eq("item_id", item_id);
    if (remove) return oops("tasks/picks", remove);
  }
  const after = await read();
  if (after.error) return oops("tasks/picks", after.error);
  return Response.json({ picks: after.data.map((p) => p.item_id) });
}
