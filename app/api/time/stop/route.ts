import { createClient, getUserId } from "@/lib/supabase/server";
import { RUNNING_COLUMNS } from "@/lib/timer/session";
import { oops } from "@/lib/oops";

/** Stop now. The description comes afterwards (PATCH), so walking away from the dialog never loses the session. */
export async function POST() {
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });

  const { data: running, error: findError } = await supabase
    .from("time_sessions").select(RUNNING_COLUMNS).is("ended_at", null).maybeSingle();
  if (findError) return oops("time/stop", findError);
  if (!running) return Response.json({ error: "No timer is running" }, { status: 409 });

  // ended_at must be after started_at, even if this server's clock is a little behind the database's.
  const ended = new Date(Math.max(Date.now(), Date.parse(running.started_at) + 1000));
  const { data, error } = await supabase
    .from("time_sessions").update({ ended_at: ended.toISOString() })
    .eq("id", running.id).is("ended_at", null).select(RUNNING_COLUMNS).maybeSingle();
  if (error) return oops("time/stop", error);
  if (!data) return Response.json({ error: "It was already stopped on another device" }, { status: 409 });
  return Response.json({ session: data });
}
