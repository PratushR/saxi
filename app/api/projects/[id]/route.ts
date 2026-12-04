import { z } from "zod";
import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

const Patch = z.strictObject({
  name: z.string().trim().min(1).max(60).optional(),
  status: z.enum(["active", "done"]).optional(),
});

/**
 * Rename a project (the old name stays as an alias, so debriefs that say it still land here), close it (it leaves the
 * pickers; needs no open tasks) or reopen it. History is never touched.
 */
export async function PATCH(request: Request, ctx: RouteContext<"/api/projects/[id]">) {
  const { id } = await ctx.params;
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const parsed = Patch.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Bad request" }, { status: 400 });
  const { name, status } = parsed.data;

  const { data: project, error: readError } = await supabase.from("projects").select("id, name, aliases").eq("id", id).maybeSingle();
  if (readError) return oops("projects/[id]", readError);
  if (!project) return Response.json({ error: "Project not found" }, { status: 404 });
  if (status === "done") {
    const { count } = await supabase.from("items").select("id", { count: "exact", head: true }).eq("project_id", id).eq("status", "open");
    if (count) return Response.json({ error: `Move or finish its ${count === 1 ? "open task" : `${count} open tasks`} first` }, { status: 409 });
  }
  const renamed = name && name !== project.name;
  if (renamed) {
    const { data: clash } = await supabase.from("projects").select("id").ilike("name", name.replace(/[%_\\]/g, "\\$&")).neq("id", id).limit(1).maybeSingle();
    if (clash) return Response.json({ error: `“${name}” already exists. Merge into it instead.` }, { status: 409 });
  }
  const aliases: string[] = project.aliases ?? [];
  const { data, error } = await supabase.from("projects").update({
    ...(renamed && {
      name,
      aliases: [...new Set([...aliases.filter((a) => a.toLowerCase() !== name.toLowerCase()), project.name])],
    }),
    ...(status && { status }),
  }).eq("id", id).select("id, name, status").maybeSingle();
  if (error) return oops("projects/[id]", error);
  return Response.json({ project: data });
}

/** Delete a project that should never have existed (a wrong label): its tasks, timeline and time stay, unlabelled. */
export async function DELETE(_request: Request, ctx: RouteContext<"/api/projects/[id]">) {
  const { id } = await ctx.params;
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const { data, error } = await supabase.from("projects").delete().eq("id", id).select("id").maybeSingle();
  if (error) return oops("projects/[id]", error);
  if (!data) return Response.json({ error: "Project not found" }, { status: 404 });
  return Response.json({ deleted: id });
}
