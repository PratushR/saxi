import { after } from "next/server";
import { z } from "zod";
import { answerRounds } from "@/lib/extraction/context";
import { processEntry } from "@/lib/pipeline/process-entry";
import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

export const maxDuration = 300;                      // extraction runs again in after()

const Body = z.object({ text: z.string().trim().min(1).max(5_000) });

/**
 * His answer to Saxi's questions after a debrief (Upgrades A4, the walkie-talkie): the round is added to the
 * transcript ("Saxi asked: … / They answered: …") and the debrief is read again with it. Two rounds at most.
 */
export async function POST(request: Request, ctx: RouteContext<"/api/entries/[id]/answer">) {
  const { id } = await ctx.params;
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Say or type an answer first" }, { status: 400 });

  const { data: e } = await supabase.from("entries").select("status, transcript, extraction").eq("id", id).maybeSingle();
  if (!e) return Response.json({ error: "Not found" }, { status: 404 });
  const questions: string[] = e.extraction?.questions ?? [];
  if (e.status !== "needs_review" || !questions.length) return Response.json({ status: e.status }, { status: 409 });
  if (answerRounds(e.transcript ?? "") >= 2) return Response.json({ error: "Two rounds is the most; edit the cards instead" }, { status: 409 });

  const transcript = `${(e.transcript ?? "").trim()}\n\nSaxi asked: ${questions.join(" ")}\nThey answered: ${body.data.text}`;
  const { error } = await supabase.from("entries").update({ transcript }).eq("id", id).eq("status", "needs_review");
  if (error) return oops("entries/[id]/answer", error);
  after(() => processEntry(id));
  return Response.json({ status: "processing" }, { status: 202 });
}
