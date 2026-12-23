import { mergePicks, picksDay, type ReviewContent } from "@/lib/review/build";
import { createClient, getUserId } from "@/lib/supabase/server";
import { localDay } from "@/lib/time";
import { oops } from "@/lib/oops";

/**
 * "Make these Monday's 3": the review's suggested picks become the focus for the day they are for (picksDay: the first
 * after its week that isn't a day off, or today once that has passed). They go first; what was already picked for that
 * day, by talking or by a tap, keeps the places left. Only tasks still open count.
 */
export async function POST(_request: Request, ctx: RouteContext<"/api/review/[id]/picks">) {
  const { id } = await ctx.params;
  const supabase = await createClient();
  const userId = await getUserId(supabase);
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const [{ data: review }, settings] = await Promise.all([
    supabase.from("reviews").select("period_end, content").eq("id", id).maybeSingle(),
    supabase.from("settings").select("disconnect_days").maybeSingle(),
  ]);
  if (!review) return Response.json({ error: "Not found" }, { status: 404 });
  if (settings.error) return oops("review/[id]/picks", settings.error);

  const wanted = ((review.content as ReviewContent).picks ?? []).map((p) => p.id);
  if (!wanted.length) return Response.json({ error: "This review has no picks to make." }, { status: 409 });
  const day = picksDay(review.period_end, settings.data?.disconnect_days ?? [], localDay());
  const focus = await supabase.from("focus").select("item_id").eq("day", day).order("rank");
  if (focus.error) return oops("review/[id]/picks", focus.error);
  const made = focus.data.map((f) => f.item_id as string);
  const items = await supabase.from("items").select("id").in("id", [...wanted, ...made]).eq("status", "open");
  if (items.error) return oops("review/[id]/picks", items.error);
  const open = items.data.map((o) => o.id as string);
  if (!wanted.some((x) => open.includes(x))) return Response.json({ error: "None of these tasks is still open." }, { status: 409 });

  // Written over the day's rows, then the ranks past the last go: an error on the way never leaves the day without picks.
  const picks = mergePicks(wanted, made, open);
  const { error } = await supabase.from("focus")
    .upsert(picks.map((item_id, i) => ({ user_id: userId, day, rank: i + 1, item_id })), { onConflict: "user_id,day,rank" });
  if (error) return oops("review/[id]/picks", error);
  const rest = await supabase.from("focus").delete().eq("day", day).gt("rank", picks.length);
  if (rest.error) return oops("review/[id]/picks", rest.error);
  const left = made.filter((x) => open.includes(x) && !picks.includes(x));
  if (left.length) {
    const dated = await supabase.from("items").update({ due_date: day }).in("id", left).or(`due_date.is.null,due_date.lt.${day}`);
    if (dated.error) return oops("review/[id]/picks", dated.error);
  }
  return Response.json({ day, picks });
}
