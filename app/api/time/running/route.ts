import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

/**
 * The running timer, if any: when it started and the task it's on. The bottom bar shows it on every screen, and the
 * break bell (Upgrades B7) reads the break settings from here too.
 */
export async function GET() {
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const [{ data, error }, settings] = await Promise.all([
    supabase.from("time_sessions").select("id, started_at, item_id, item:items(title)").is("ended_at", null).maybeSingle(),
    supabase.from("settings").select("breaks_on, break_after_min, break_min").maybeSingle(),
  ]);
  if (error) return oops("time/running", error);
  const s = settings.data;
  return Response.json({ running: data, breaks: s?.breaks_on === false ? null : { after: s?.break_after_min ?? 50, length: s?.break_min ?? 10 } });
}
