import { z } from "zod";
import { sendEmail } from "@/lib/email";
import { SUPPORT_EMAIL } from "@/lib/legal";
import { oops } from "@/lib/oops";
import { createAdminClient } from "@/lib/supabase/admin";
import { getUserId } from "@/lib/supabase/server";

// "Report" beside what Saxi's AI wrote (components/ai-mark.tsx; LAUNCH_PLAN §2a #13). Google Play asks it of an app
// with AI answers: a person can flag one without leaving the app. The words as shown are kept in `ai_reports` and
// mailed to the team; the recording they came from is named only when it is this person's own.
const Report = z.strictObject({ place: z.enum(["answer", "question"]), entry_id: z.uuid().optional(), shown: z.string().trim().min(1).max(8000) });
const PER_DAY = 10;

export async function POST(request: Request) {
  const userId = await getUserId();
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const body = Report.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Bad request" }, { status: 400 });
  const { place, shown } = body.data;
  const db = createAdminClient();
  const room = await db.rpc("take_quota", { p_key: `user:${userId}:report`, p_bucket: new Date().toISOString().slice(0, 10), p_amount: 1, p_cap: PER_DAY });
  if (room.error) return oops("report", room.error);
  if (room.data !== true) return Response.json({ error: "That's enough for today. Thank you." }, { status: 429 });
  const own = body.data.entry_id ? await db.from("entries").select("id").eq("id", body.data.entry_id).eq("user_id", userId).maybeSingle() : null;
  if (own?.error) return oops("report", own.error);
  const { error } = await db.from("ai_reports").insert({ user_id: userId, place, shown, entry_id: own?.data?.id ?? null });
  if (error) return oops("report", error);
  // The row is the record; the mail is how the team hears of it, so a mail that doesn't go out loses nothing.
  await sendEmail(SUPPORT_EMAIL, "An AI answer was reported", `Where: Saxi's ${place}\nAccount: ${userId}${own?.data ? `\nRecording: ${own.data.id}` : ""}\n\nWhat Saxi's AI wrote:\n\n${shown}`)
    .catch((e) => console.error("report mail", e instanceof Error ? e.message : e));
  return Response.json({ ok: true });
}
