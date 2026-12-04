import { z } from "zod";
import { createClient, getUserId } from "@/lib/supabase/server";
import { Day, movedByHim, RepeatBody, Time } from "../schema";
import { oops } from "@/lib/oops";

const Patch = z.strictObject({
  title: z.string().trim().min(1).max(500).optional(),
  notes: z.string().max(20_000).optional(),
  project_id: z.uuid().nullable().optional(),                  // move to another list (null = My Tasks)
  due_date: Day.nullable().optional(),
  due_time: Time.nullable().optional(),
  starred: z.boolean().optional(),
  repeat: RepeatBody.nullable().optional(),
  status: z.enum(["done", "open", "dropped", "restore"]).optional(),
  decided: z.boolean().optional(),                             // from the decision card: it won't ask again until 3 more moves
});

/** One change, applied and logged by update_task (pushes, done, reopen, delete and undo). */
export async function PATCH(request: Request, ctx: RouteContext<"/api/tasks/[id]">) {
  const { id } = await ctx.params;
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const parsed = Patch.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Bad request" }, { status: 400 });
  // Explicit nulls must reach SQL as JSON nulls ("clear the date"); missing keys mean "leave it".
  const { data, error } = await supabase.rpc("update_task", { p_item: id, p: parsed.data });
  if (error) return error.code === "PT404" ? Response.json({ error: error.message }, { status: 404 }) : oops("tasks", error);
  if (parsed.data.project_id !== undefined) await movedByHim(supabase, id, parsed.data.project_id);
  return Response.json({ task: data });
}
