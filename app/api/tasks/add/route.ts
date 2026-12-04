import { z } from "zod";
import { createClient, getUserId } from "@/lib/supabase/server";
import { parseTasks, type NewTask } from "@/lib/tasks-ai";
import { markHisPick } from "../schema";
import {  } from "@/lib/oops";

export const maxDuration = 60;

const Add = z.strictObject({ text: z.string().trim().min(1).max(4000), project_id: z.uuid().nullable().optional() });

/**
 * Tasks from his words, typed or said. Gemini splits a list into tasks and reads each one's day, time and project;
 * inside a list (project_id given, null = My Tasks) that list wins over the project it reads. If Gemini doesn't go
 * through, one task is added exactly as typed (understood: false), so nothing he wrote is lost.
 */
export async function POST(request: Request) {
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const parsed = Add.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Bad request" }, { status: 400 });
  const { text, project_id } = parsed.data;

  const { data: projects } = await supabase.from("projects").select("id, name, aliases, description").eq("status", "active").order("name");
  let tasks: NewTask[];
  let understood = true;
  let models: unknown;
  try {
    const r = await parseTasks(text, (projects ?? []).map((p) => ({ ...p, aliases: p.aliases ?? [] })));
    [tasks, models] = [r.tasks, r.models];
  } catch (e) {
    [understood, models] = [false, { error: e instanceof Error ? e.message : String(e) }];
    tasks = [{ title: text.slice(0, 500), project_id: null, due_date: null, due_time: null }];
  }
  if (project_id !== undefined) tasks = tasks.map((t) => ({ ...t, project_id }));

  // create_task puts each new task on top of its list, so the last one goes in first and his order survives.
  const created = [];
  for (const t of [...tasks].reverse()) {
    const { data, error } = await supabase.rpc("create_task", { p: t });
    if (error) { console.error("tasks/add", error.message); return Response.json({ error: "That didn't go through.", tasks: created }, { status: 500 }); }
    created.unshift(data);
  }
  if (project_id) await markHisPick(supabase, created.map((t) => t.id));   // said inside a list: that list is his pick
  console.info(JSON.stringify({ route: "tasks/add", understood, count: created.length, models }));
  return Response.json({ tasks: created, understood });
}
