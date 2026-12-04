import { z } from "zod";
import { addWords, recordFeedback } from "@/lib/feedback";
import { createAdminClient } from "@/lib/supabase/admin";
import { getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

// "How is Saxi going?" in Quest → Tasks (lib/feedback.ts): an answer, or the question closed (rating null); then,
// if they like, a few words for that answer.
const Answer = z.strictObject({ rating: z.enum(["bad", "fine", "good"]).nullable() });
const Words = z.strictObject({ id: z.uuid(), words: z.string().trim().min(1).max(2000) });
const PER_DAY = 6;                                            // the question shows every day and a half; this stops a loop

export async function POST(request: Request) {
  const userId = await getUserId();
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const body = Answer.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Bad request" }, { status: 400 });
  const db = createAdminClient();
  const room = await db.rpc("take_quota", { p_key: `user:${userId}:feedback`, p_bucket: new Date().toISOString().slice(0, 10), p_amount: 1, p_cap: PER_DAY });
  if (room.error) return oops("feedback", room.error);
  if (room.data !== true) return Response.json({ error: "That's enough for today. Thank you." }, { status: 429 });
  try {
    return Response.json(await recordFeedback(db, userId, body.data.rating));
  } catch (e) {
    console.error("feedback", e);
    return Response.json({ error: "That didn't go through." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const userId = await getUserId();
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const body = Words.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Bad request" }, { status: 400 });
  try {
    const found = await addWords(createAdminClient(), userId, body.data.id, body.data.words);
    return found ? Response.json({ ok: true }) : Response.json({ error: "Not found" }, { status: 404 });
  } catch (e) {
    console.error("feedback words", e);
    return Response.json({ error: "That didn't go through." }, { status: 500 });
  }
}
