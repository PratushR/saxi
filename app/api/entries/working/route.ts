import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

/**
 * How many recordings Sakshi is reading right now; the Sakshi tab's mark turns while this is above 0.
 * Only entries touched in the last 10 minutes count, so one stuck in "uploaded" can't keep it turning forever.
 */
export async function GET() {
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const { count, error } = await supabase
    .from("entries")
    .select("id", { count: "exact", head: true })
    .in("status", ["uploaded", "transcribing", "extracting"])
    .gt("updated_at", new Date(Date.now() - 10 * 60_000).toISOString());
  if (error) return oops("entries/working", error);
  return Response.json({ count: count ?? 0 });
}
