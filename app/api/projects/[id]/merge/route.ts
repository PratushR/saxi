import { z } from "zod";
import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

const Merge = z.strictObject({ into: z.uuid() });

/** Fold this project into another: its tasks, timeline and time move over, its name becomes an alias, then it goes. */
export async function POST(request: Request, ctx: RouteContext<"/api/projects/[id]/merge">) {
  const { id } = await ctx.params;
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const parsed = Merge.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Bad request" }, { status: 400 });
  const { data, error } = await supabase.rpc("merge_projects", { p_from: id, p_into: parsed.data.into });
  if (error) return error.code === "PT400" ? Response.json({ error: error.message }, { status: 400 }) : oops("projects/merge", error);
  return Response.json({ merged: data });
}
