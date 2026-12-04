import { speak } from "@/lib/ai/gemini";
import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

export const maxDuration = 60;

/** One of the goals interview's questions, spoken (Gemini TTS, as Saxi's answers are). */
export async function GET(request: Request) {
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const q = (new URL(request.url).searchParams.get("q") ?? "").trim();
  if (!q || q.length > 400) return Response.json({ error: "No question" }, { status: 400 });
  try {
    const { wav } = await speak(q);
    return new Response(new Uint8Array(wav), { headers: { "Content-Type": "audio/wav", "Cache-Control": "private, max-age=3600" } });
  } catch (err) {
    return oops("goals/speak", err, 502);
  }
}
