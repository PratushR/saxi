import { z } from "zod";
import { addToProfile, corrections, mishearings } from "@/lib/notes/learn";
import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

export const maxDuration = 60;

const Body = z.object({ before: z.string().max(50_000), after: z.string().max(50_000) });

/**
 * The first edit of a fresh voice note → the misheard terms worth learning, saved to the voice profile:
 * the term joins settings.vocabulary (every mic's spelling list) and "heard => meant" joins
 * settings.corrections (used by the notes cleanup only). → { fixes, usage }
 */
export async function POST(request: Request) {
  const supabase = await createClient();
  const userId = await getUserId(supabase);
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Send { before, after }" }, { status: 400 });

  try {
    const { fixes, usage } = await mishearings(corrections(body.data.before, body.data.after));
    if (!fixes.length) return Response.json({ fixes, usage });
    const { data, error } = await supabase.from("settings").select("vocabulary, corrections").maybeSingle();
    if (error) throw error;
    // update, not upsert: the row is made at sign-up, and people may change columns of it, not insert one (W5).
    const { error: saveError } = await supabase.from("settings").update({
      vocabulary: addToProfile(data?.vocabulary ?? [], fixes.map((f) => f.split(" => ")[1])),
      corrections: addToProfile(data?.corrections ?? [], fixes),
    }).eq("user_id", userId);
    if (saveError) throw saveError;
    return Response.json({ fixes, usage });
  } catch (e) {
    return oops("notes/learn", e, 502);
  }
}
