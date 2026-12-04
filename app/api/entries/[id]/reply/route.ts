import { speak } from "@/lib/ai/gemini";
import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

export const maxDuration = 60;

/**
 * Sakshi's answer to an entry, read aloud: WAV from Gemini TTS. The phone keeps it in memory for replays.
 * `?what=questions` reads out the questions she has for him after a debrief instead (A4).
 */
export async function GET(request: Request, ctx: RouteContext<"/api/entries/[id]/reply">) {
  const { id } = await ctx.params;
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });

  const { data: e } = await supabase.from("entries").select("extraction").eq("id", id).maybeSingle();
  const questions = new URL(request.url).searchParams.get("what") === "questions";
  const text: unknown = questions ? (e?.extraction?.questions ?? []).join(" ") : e?.extraction?.reply?.answer;
  if (typeof text !== "string" || !text) return Response.json({ error: "No answer on this entry" }, { status: 404 });
  try {
    const { wav } = await speak(text);
    return new Response(new Uint8Array(wav), { headers: { "Content-Type": "audio/wav", "Cache-Control": "no-store" } });
  } catch (err) {
    return oops("entries/reply", err, 502);
  }
}
