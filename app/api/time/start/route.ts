import { z } from "zod";
import { createClient, getUserId } from "@/lib/supabase/server";
import { RUNNING_COLUMNS } from "@/lib/timer/session";
import { oops } from "@/lib/oops";

const Start = z.strictObject({ item_id: z.uuid().optional() }).catch({});

/**
 * Start the timer, optionally on a task (the session takes the task's project), or return the one already
 * running: a double tap or a second device is harmless. The partial unique index time_sessions_one_running
 * makes a second running timer impossible.
 */
export async function POST(request: Request) {
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const { item_id } = Start.parse(await request.json().catch(() => ({})));
  const running = () => supabase.from("time_sessions").select(RUNNING_COLUMNS).is("ended_at", null).maybeSingle();

  const existing = await running();
  if (existing.data) return Response.json({ running: existing.data, already: true });

  let project_id: string | null = null;
  if (item_id) {
    const { data: item } = await supabase.from("items").select("project_id").eq("id", item_id).maybeSingle();
    if (!item) return Response.json({ error: "Task not found" }, { status: 404 });
    project_id = item.project_id;
  }
  const { data, error } = await supabase.from("time_sessions")
    .insert({ started_at: new Date().toISOString(), item_id: item_id ?? null, project_id })
    .select(RUNNING_COLUMNS).single();
  if (error?.code === "23505") {                       // lost the race to another device
    const raced = await running();
    if (raced.data) return Response.json({ running: raced.data, already: true });
  }
  if (error) return oops("time/start", error);
  return Response.json({ running: data, already: false });
}
