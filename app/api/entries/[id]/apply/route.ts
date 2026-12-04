import { z } from "zod";
import { Op } from "@/lib/extraction/schema";
import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

const Body = z.object({ ops: z.array(Op).max(200) });

/** Apply the ops he ticked. One transaction in Postgres; a second apply gets 409. */
export async function POST(request: Request, ctx: RouteContext<"/api/entries/[id]/apply">) {
  const { id } = await ctx.params;
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });

  const body = Body.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return Response.json({ error: "These changes don't look right", detail: body.error.issues }, { status: 400 });

  // As the user (RLS), so the function can only touch his rows.
  const { data, error } = await supabase.rpc("apply_extraction", { p_entry_id: id, p_ops: body.data.ops });
  if (error) {
    const status = error.code === "PT409" ? 409 : error.code === "PT404" ? 404 : error.code === "PT400" ? 400 : 500;
    if (status === 500) return oops("entries/apply", error);
    return Response.json({ error: error.message }, { status });   // the function's own words: "entry … not found"
  }
  return Response.json(data);
}
