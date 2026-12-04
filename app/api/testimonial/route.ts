import { z } from "zod";
import { decideReview, loadReviews, submitReview } from "@/lib/feedback";
import { createAdminClient } from "@/lib/supabase/admin";
import { getUserId } from "@/lib/supabase/server";

// A person's line for saxi.me (lib/feedback.ts): theirs to send (with the box ticked), to read and to remove; the
// owner's to say Yes or No to. The owner's part answers only for an admin.
const Line = z.strictObject({ words: z.string().trim().min(1).max(600), name: z.string().trim().min(1).max(60), consent: z.literal(true) });
const Decision = z.strictObject({ user_id: z.uuid(), approve: z.boolean() });
const PER_DAY = 5;                                            // each one emails the owner

const signedIn = async () => (await getUserId()) ?? Response.json({ error: "Sign in first" }, { status: 401 });
const oops = (what: string, e: unknown) => { console.error(what, e); return Response.json({ error: "That didn't go through." }, { status: 500 }); };

export async function GET() {
  const userId = await signedIn();
  if (userId instanceof Response) return userId;
  try { return Response.json(await loadReviews(createAdminClient(), userId)); } catch (e) { return oops("reviews", e); }
}

export async function POST(request: Request) {
  const userId = await signedIn();
  if (userId instanceof Response) return userId;
  const body = Line.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Write a line, a name, and tick the box." }, { status: 400 });
  const db = createAdminClient();
  const room = await db.rpc("take_quota", { p_key: `user:${userId}:review`, p_bucket: new Date().toISOString().slice(0, 10), p_amount: 1, p_cap: PER_DAY });
  if (room.error) return oops("review quota", room.error);
  if (room.data !== true) return Response.json({ error: "That's enough changes for today. Try again tomorrow." }, { status: 429 });
  try { await submitReview(db, userId, body.data.words, body.data.name); return Response.json({ ok: true }); } catch (e) { return oops("review", e); }
}

/** Remove their own, any time. */
export async function DELETE() {
  const userId = await signedIn();
  if (userId instanceof Response) return userId;
  const { error } = await createAdminClient().from("testimonials").delete().eq("user_id", userId);
  return error ? oops("review remove", error) : Response.json({ ok: true });
}

/** The owner's Yes or No. */
export async function PATCH(request: Request) {
  const userId = await signedIn();
  if (userId instanceof Response) return userId;
  const body = Decision.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Bad request" }, { status: 400 });
  try {
    const done = await decideReview(createAdminClient(), userId, body.data.user_id, body.data.approve);
    return done ? Response.json({ ok: true }) : Response.json({ error: "Not found" }, { status: 404 });
  } catch (e) { return oops("review decision", e); }
}
