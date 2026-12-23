import { z } from "zod";
import { createClient, getUserId } from "@/lib/supabase/server";
import { TASK_COLUMNS } from "@/lib/tasks";
import { addDays, localDay } from "@/lib/time";
import { Day, markHisPick, RepeatBody, Time } from "./schema";
import { oops } from "@/lib/oops";

/**
 * Every open task, tasks done in the last 30 days, the lists (active projects), today's picks (item ids in rank
 * order: the focus table, filled by debriefs and by "Pick for today"), and which task the timer is on. `order`: the
 * last 14 days' picks, for someone who puts their weekly goal first (settings.order_on); null for everyone else.
 */
export async function GET() {
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const today = localDay();
  const [open, done, lists, picks, running, settings] = await Promise.all([
    supabase.from("items").select(TASK_COLUMNS).eq("status", "open").limit(2000),
    supabase.from("items").select(TASK_COLUMNS).eq("status", "done").gte("completed_at", since)
      .order("completed_at", { ascending: false }).limit(500),
    supabase.from("projects").select("id, name").eq("status", "active").order("name"),
    supabase.from("focus").select("day, rank, item_id").gte("day", addDays(today, -13)).lte("day", today).order("day").order("rank"),
    supabase.from("time_sessions").select("item_id").is("ended_at", null).maybeSingle(),
    supabase.from("settings").select("order_on").maybeSingle(),
  ]);
  // Not settings: a switch that can't be read counts as off, and the list still comes.
  const error = open.error ?? done.error ?? lists.error ?? picks.error ?? running.error;
  if (error) return oops("tasks", error);
  return Response.json({
    tasks: [...(open.data ?? []), ...(done.data ?? [])],
    lists: lists.data,
    picks: (picks.data ?? []).filter((p) => p.day === today).map((p) => p.item_id),
    order: settings.data?.order_on ? { picks: picks.data ?? [] } : null,
    timer: { running: Boolean(running.data), item_id: running.data?.item_id ?? null },
  });
}

const Create = z.strictObject({
  title: z.string().trim().min(1).max(500),
  project_id: z.uuid().nullable().optional(),
  parent_id: z.uuid().nullable().optional(),
  notes: z.string().max(20_000).optional(),
  due_date: Day.nullable().optional(),
  due_time: Time.nullable().optional(),
  starred: z.boolean().optional(),
  repeat: RepeatBody.nullable().optional(),
});

/** New task at the top of its list (create_task logs it as 'created'). */
export async function POST(request: Request) {
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const parsed = Create.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Bad request" }, { status: 400 });
  const { data, error } = await supabase.rpc("create_task", { p: parsed.data });
  if (error) return oops("tasks", error);
  if (parsed.data.project_id && !parsed.data.parent_id) await markHisPick(supabase, [data.id]);   // made inside a list
  return Response.json({ task: data });
}
