import { createClient, getUserId } from "@/lib/supabase/server";
import { breakdownSteps } from "@/lib/tasks-ai";
import { oops } from "@/lib/oops";

export const maxDuration = 60;

/** Gemini's 2 or 3 first steps for a task. Only suggestions: the sheet adds the ones he keeps as subtasks. */
export async function POST(_request: Request, ctx: RouteContext<"/api/tasks/[id]/breakdown">) {
  const { id } = await ctx.params;
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });

  const { data: task } = await supabase.from("items").select("title, notes, project_id").eq("id", id).maybeSingle();
  if (!task) return Response.json({ error: "Task not found" }, { status: 404 });
  const [project, kids] = await Promise.all([
    task.project_id ? supabase.from("projects").select("name").eq("id", task.project_id).maybeSingle() : null,
    supabase.from("items").select("title").eq("parent_id", id).neq("status", "dropped"),
  ]);
  try {
    const r = await breakdownSteps({ title: task.title, notes: task.notes, project: project?.data?.name ?? null, existing: (kids.data ?? []).map((k) => k.title) });
    console.info(JSON.stringify({ route: "tasks/breakdown", models: r.models }));
    return Response.json({ steps: r.steps });
  } catch (e) {
    return oops("tasks/breakdown", e, 502, "No steps came back.");
  }
}
