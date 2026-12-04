import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

// Only entries that are waiting on him; one mid-transcription would be overwritten when processing ends.
const ARCHIVABLE = ["uploaded", "needs_review", "failed"];

/** Archive an entry: off the home screen, never on the timeline, row and audio kept. */
export async function POST(_request: Request, ctx: RouteContext<"/api/entries/[id]/archive">) {
  const { id } = await ctx.params;
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });

  const { data, error } = await supabase
    .from("entries")
    .update({ status: "archived", archived_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("id", id)
    .in("status", ARCHIVABLE)
    .select("id")
    .maybeSingle();
  if (error) return oops("entries/[id]/archive", error);
  if (!data) return Response.json({ error: "This entry can't be archived right now" }, { status: 409 });
  return Response.json({ status: "archived" });
}
