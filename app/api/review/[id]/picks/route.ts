import type { ReviewContent } from "@/lib/review/build";
import { createClient, getUserId } from "@/lib/supabase/server";
import { addDays, localDay } from "@/lib/time";
import { oops } from "@/lib/oops";

/**
 * "Make these Monday's 3": the review's suggested picks become the focus for the Monday after its week (or today,
 * if that Monday has passed), replacing that day's picks. Only tasks still open count.
 */
export async function POST(_request: Request, ctx: RouteContext<"/api/review/[id]/picks">) {
  const { id } = await ctx.params;
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const { data: review } = await supabase.from("reviews").select("period_end, content").eq("id", id).maybeSingle();
  if (!review) return Response.json({ error: "Not found" }, { status: 404 });

  const wanted = ((review.content as ReviewContent).picks ?? []).map((p) => p.id);
  if (!wanted.length) return Response.json({ error: "This review has no picks to make." }, { status: 409 });
  const { data: open, error: openError } = await supabase.from("items").select("id").in("id", wanted).eq("status", "open");
  if (openError) return oops("review/[id]/picks", openError);
  const still = wanted.filter((x) => (open ?? []).some((o) => o.id === x)).slice(0, 3);
  if (!still.length) return Response.json({ error: "None of these tasks is still open." }, { status: 409 });

  const monday = addDays(review.period_end, 1);
  const day = monday < localDay() ? localDay() : monday;
  const cleared = await supabase.from("focus").delete().eq("day", day);
  if (cleared.error) return oops("review/[id]/picks", cleared.error);
  const { error } = await supabase.from("focus").insert(still.map((item_id, i) => ({ day, rank: i + 1, item_id })));
  if (error) return oops("review/[id]/picks", error);
  return Response.json({ day, picks: still });
}
