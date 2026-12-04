import { z } from "zod";
import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

const Patch = z.strictObject({ name: z.string().trim().min(1).max(60).optional(), hide: z.literal(true).optional() });

/** Rename a list (its project), or hide it. Hiding needs it empty of open tasks, and keeps all history. */
export async function PATCH(request: Request, ctx: RouteContext<"/api/tasks/lists/[id]">) {
  const { id } = await ctx.params;
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const parsed = Patch.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Bad request" }, { status: 400 });

  if (parsed.data.hide) {
    const { count } = await supabase.from("items").select("id", { count: "exact", head: true }).eq("project_id", id).eq("status", "open");
    if (count) return Response.json({ error: "Move or finish its open tasks first" }, { status: 409 });
  }
  const { data, error } = await supabase.from("projects")
    .update({ ...(parsed.data.name && { name: parsed.data.name }), ...(parsed.data.hide && { status: "done" }) })
    .eq("id", id).select("id, name").maybeSingle();
  if (error) return oops("tasks/lists/[id]", error);
  if (!data) return Response.json({ error: "List not found" }, { status: 404 });
  return Response.json({ list: data });
}
