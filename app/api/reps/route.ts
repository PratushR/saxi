import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";
import { daysBetween, localDay } from "@/lib/time";

// The one door for Reps, the owner's affirmation counter (a separate app, which never holds Saxi's service key). Called
// server to server with `Authorization: Bearer <REPS_SECRET>`, and only ever about the owner:
//   GET   his note titled "the one" (his affirmations) → { title, body, updatedAt }
//   POST  { days: [{ habitId, habit, localDate, count, firstAt, lastAt }] } → one ledger line per habit and day, kept
//         up to date as the count grows (type "note": shown on the day, never its headline, never counted as done, never
//         filed; external_ref reps:<habitId>:<localDate>). A count of 0 removes the line. Sending the same days twice
//         changes nothing.
// No REPS_SECRET set: 503 and nothing happens. Reads only `notes`, writes only `events`.

const digest = (s: string) => createHash("sha256").update(s).digest();
const NOTE = "the one";
const REF = "reps:";                                           // lib/night/timeline.ts knows these lines by it

/** 503 until REPS_SECRET is set, 401 for a wrong or missing secret, null when the caller is Reps. */
function refuse(request: Request): Response | null {
  const given = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1] ?? "";
  const secret = process.env.REPS_SECRET;
  if (!secret) return Response.json({ error: "Not set up" }, { status: 503 });
  if (!timingSafeEqual(digest(given), digest(secret))) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return null;
}

// A real date (the pipe stops there first), at most 2 days ahead and 400 back.
const Day = z.iso.date().pipe(z.string().refine((d) => daysBetween(localDay(), d) <= 2 && daysBetween(d, localDay()) <= 400, "too far from today"));
const DayTotal = z.object({
  habitId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  // Shown in the ledger: no control or text-direction characters.
  habit: z.string().max(200).transform((s) => s.replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, "").trim()).pipe(z.string().min(1).max(60)),
  localDate: Day,
  count: z.number().int().min(0).max(100_000),
  firstAt: z.iso.datetime({ offset: true }),
  lastAt: z.iso.datetime({ offset: true }),
});
const Body = z.object({ days: z.array(DayTotal).max(60) });

export async function GET(request: Request) {
  const no = refuse(request);
  if (no) return no;
  const db = createAdminClient();
  const owner = await getOwnerId(db);
  // By title, not id: he can make a new "the one" from his phone if this one goes to Trash (a merge, say).
  const { data, error } = await db.from("notes").select("title, body, updated_at")
    .eq("user_id", owner).is("trashed_at", null).ilike("title", `%${NOTE}%`).order("updated_at", { ascending: false }).limit(20);
  if (error) {
    console.error(JSON.stringify({ route: "reps", read: error.code }));
    return Response.json({ error: "Couldn't read the note" }, { status: 500 });
  }
  const note = (data ?? []).find((n) => n.title.trim().toLowerCase() === NOTE);
  if (!note) return Response.json({ error: `No note titled "${NOTE}"` }, { status: 404 });
  return Response.json({ title: note.title, body: note.body, updatedAt: new Date(note.updated_at).toISOString() });
}

export async function POST(request: Request) {
  const no = refuse(request);
  if (no) return no;
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: z.prettifyError(body.error) }, { status: 400 });
  const db = createAdminClient();
  const owner = await getOwnerId(db);

  const latest = new Map(body.data.days.map((d) => [`${REF}${d.habitId}:${d.localDate}`, d]));   // the same day twice: the last one
  const gone = [...latest].filter(([, d]) => d.count === 0).map(([ref]) => ref);
  const rows = [...latest].filter(([, d]) => d.count > 0).map(([ref, d]) => ({
    user_id: owner, occurred_on: d.localDate, occurred_at: d.lastAt, type: "note", source: "system", external_ref: ref,
    text: `${d.habit}: ${d.count} rep${d.count === 1 ? "" : "s"}`,
    meta: { reps: { habit_id: d.habitId, habit: d.habit, count: d.count, first_at: d.firstAt, last_at: d.lastAt } },
  }));
  if (gone.length) {
    const { error } = await db.from("events").delete().eq("user_id", owner).eq("source", "system").in("external_ref", gone);
    if (error) {
      console.error(JSON.stringify({ route: "reps", delete: error.code }));
      return Response.json({ error: "Couldn't save" }, { status: 500 });
    }
  }
  if (rows.length) {
    const { error } = await db.from("events").upsert(rows, { onConflict: "user_id,source,external_ref" });
    if (error) {
      console.error(JSON.stringify({ route: "reps", upsert: error.code }));
      return Response.json({ error: "Couldn't save" }, { status: 500 });
    }
  }
  return Response.json({ ok: true });
}
