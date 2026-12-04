import { after } from "next/server";
import { z } from "zod";
import { DAY_MS, outsidePause, scrubScreen } from "@/lib/autotrack/activity";
import { fileActivity } from "@/lib/autotrack/file";
import { pcOwner, unknownPc } from "@/lib/pc-token";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

export const maxDuration = 60;

const Window = z.strictObject({
  id: z.uuid(),
  app: z.string().trim().min(1).max(120),
  title: z.string().max(400),
  screen: z.string().max(400).optional(),               // words read off the window on the PC, scrubbed there and again here
  started_at: z.iso.datetime({ offset: true }),
  ended_at: z.iso.datetime({ offset: true }),
});
const Upload = z.strictObject({ device: z.string().trim().min(1).max(80), events: z.array(Window).max(2000) });

type Owner = { user_id: string; tracking_paused_from: string | null; tracking_paused_until: string | null; tracking_screen: boolean };
const time = (v: string | null) => (v === null ? null : v === "infinity" ? Infinity : Date.parse(v));

/**
 * The PC's watcher (desktop/saxi-watcher.py), with the PC token: the windows it saw, re-sent as they grow (same id).
 * Nothing from a pause is kept, nothing from the future, nothing older than 30 days, no window longer than a day.
 * → { stored, paused_until, screen }, so the watcher knows whether to keep watching and whether to read the screen.
 * Settled activity is then filed.
 */
export async function POST(request: Request) {
  const owner = (await pcOwner(request, "tracking_paused_from, tracking_paused_until, tracking_screen")) as Owner | null;
  if (!owner) return unknownPc();
  const body = Upload.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: body.error.issues[0]?.message ?? "Bad request" }, { status: 400 });

  const now = Date.now();
  const [from, until] = [time(owner.tracking_paused_from), time(owner.tracking_paused_until)];
  const rows = body.data.events.flatMap((e) => {
    const kept = outsidePause(Date.parse(e.started_at), Math.min(Date.parse(e.ended_at), now), from, until);
    if (!kept || kept.end < now - 30 * DAY_MS) return [];
    return [{
      ...e, screen: (owner.tracking_screen && e.screen && scrubScreen(e.screen)) || null, user_id: owner.user_id, device: body.data.device,
      // A window that says it lasted longer than a day (a clock set wrong, a made-up upload) keeps its last day.
      started_at: new Date(Math.max(kept.start, kept.end - DAY_MS)).toISOString(), ended_at: new Date(kept.end).toISOString(),
    }];
  });
  const db = createAdminClient();
  // The watcher sends once a minute; 600 an hour leaves room for several computers and stops a token used as a tap (W5).
  const room = await db.rpc("take_quota", { p_key: `user:${owner.user_id}:activity`, p_bucket: new Date(now).toISOString().slice(0, 13), p_amount: 1, p_cap: 600 });
  if (room.error) return oops("activity", room.error);
  if (room.data !== true) return Response.json({ error: "Too many uploads this hour. The watcher tries again by itself." }, { status: 429 });
  if (rows.length) {
    // And 50,000 windows a day. A watcher sees one every 5 s at most, and one back from days offline sends up to
    // 20,000; 600 uploads of 2,000 an hour would otherwise be a way to fill the database for everyone.
    const fits = await db.rpc("take_quota", { p_key: `user:${owner.user_id}:activity-rows`, p_bucket: new Date(now).toISOString().slice(0, 10), p_amount: rows.length, p_cap: 50_000 });
    if (fits.error) return oops("activity", fits.error);
    if (fits.data !== true) return Response.json({ error: "Too many windows today. The watcher tries again by itself." }, { status: 429 });
    // (user_id, id): a re-sent window updates its own row, and an id another person's row has can never overwrite theirs.
    const { error } = await db.from("activity").upsert(rows, { onConflict: "user_id,id" });
    if (error) return oops("activity", error);
  }
  // The check-in, every minute even while nobody is at the PC: the Timer screen shows the watcher is alive.
  await db.from("settings").update({ tracking_seen_at: new Date(now).toISOString(), tracking_device: body.data.device }).eq("user_id", owner.user_id);
  after(() => fileActivity(owner.user_id).catch((e) => console.error("fileActivity", e)));
  const paused = until !== null && until > now;
  return Response.json({ stored: rows.length, paused_until: paused ? owner.tracking_paused_until : null, screen: owner.tracking_screen });
}

/** What the PC had in front between ?from and ?to (ISO times): a session's sheet shows it. */
export async function GET(request: Request) {
  const supabase = await createClient();
  const userId = await getUserId(supabase);
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const q = new URL(request.url).searchParams;
  const [from, to] = [Date.parse(q.get("from") ?? ""), Date.parse(q.get("to") ?? "")];
  if (Number.isNaN(from) || Number.isNaN(to)) return Response.json({ error: "from and to must be ISO times" }, { status: 400 });
  // Row-level security already keeps this to their own rows; the filter says so here too, so it never rests on one thing.
  // The times go to the database as the times they were read as, never as the text that came in.
  const { data, error } = await supabase.from("activity").select("app, title, started_at, ended_at").eq("user_id", userId)
    .lt("started_at", new Date(to).toISOString()).gt("ended_at", new Date(from).toISOString()).order("started_at").limit(3000);
  if (error) return oops("activity", error);
  return Response.json({ events: data });
}
