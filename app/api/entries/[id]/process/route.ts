import { after } from "next/server";
import { z } from "zod";
import { processEntry } from "@/lib/pipeline/process-entry";
import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

export const maxDuration = 300; // Vercel Hobby maximum; transcription + extraction run in after()

const Body = z.object({ transcript: z.string().trim().min(1).max(50_000).optional() }).optional();

/** Start (or retry) processing. Optional { transcript } = "edit transcript and re-run". Answers 202 at once. */
export async function POST(request: Request, ctx: RouteContext<"/api/entries/[id]/process">) {
  const { id } = await ctx.params;
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });

  const body = Body.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return Response.json({ error: "Bad request" }, { status: 400 });

  // RLS: this only finds the caller's own entry.
  const { data: entry } = await supabase.from("entries").select("id, status").eq("id", id).maybeSingle();
  if (!entry) return Response.json({ error: "Not found" }, { status: 404 });
  if (entry.status === "applied" || entry.status === "archived") return Response.json({ status: entry.status }, { status: 409 });

  if (body.data?.transcript) {
    if (!["needs_review", "failed"].includes(entry.status)) return Response.json({ status: entry.status }, { status: 409 });
    const { error } = await supabase.from("entries").update({ transcript: body.data.transcript }).eq("id", id);
    if (error) return oops("entries/[id]/process", error);
  }

  after(() => processEntry(id));
  return Response.json({ status: "processing" }, { status: 202 });
}
