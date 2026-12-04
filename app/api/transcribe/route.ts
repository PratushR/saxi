import { cleanup } from "@/lib/ai/cleanup";
import { transcribe } from "@/lib/ai/gemini";
import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

export const maxDuration = 60;

/**
 * Dictation: the recording is the body (Content-Type = the recorder's type) → { text }. Nothing is stored.
 * ?cleanup=1 (voice notes) also runs the cleanup pass with his learned corrections → { text, raw, models }.
 */
export async function POST(request: Request) {
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const mime = request.headers.get("content-type") ?? "";
  if (!mime.startsWith("audio/")) return Response.json({ error: "Send the audio as the request body" }, { status: 400 });
  const clean = new URL(request.url).searchParams.get("cleanup") === "1";

  const audio = Buffer.from(await request.arrayBuffer());
  if (audio.length < 1000) return Response.json({ text: "", raw: "" });

  // His project names and spellings (learned ones included), so names come out right.
  const [projects, settings] = await Promise.all([
    supabase.from("projects").select("name, aliases").eq("status", "active"),
    supabase.from("settings").select("vocabulary, corrections").maybeSingle(),
  ]);
  const vocabulary = [
    ...(projects.data ?? []).flatMap((p) => [p.name, ...(p.aliases ?? [])]),
    ...(settings.data?.vocabulary ?? []),
  ];
  try {
    const stt = await transcribe(audio, mime, vocabulary);
    if (!clean) return Response.json({ text: stt.text });
    const cleaned = stt.text ? await cleanup(stt.text, vocabulary, settings.data?.corrections ?? []) : null;
    return Response.json({
      text: cleaned?.text ?? "", raw: stt.text,
      models: { stt: { ...stt.usage, prompt: `${stt.usage.model} verbatim` }, ...(cleaned && { cleanup: cleaned.usage }) },
    });
  } catch (e) {
    return oops("transcribe", e, 502);
  }
}
