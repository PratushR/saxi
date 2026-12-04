import { after } from "next/server";
import { z } from "zod";
import { unfiled } from "@/lib/autotrack/activity";
import { clearAuto, fileActivity } from "@/lib/autotrack/file";
import { createClient, getUserId } from "@/lib/supabase/server";
import { timeOfDay } from "@/lib/time";
import { RUNNING_COLUMNS, SESSION_COLUMNS } from "@/lib/timer/session";
import { oops } from "@/lib/oops";

export const maxDuration = 60;

const Create = z.strictObject({ started_at: z.iso.datetime({ offset: true }), ended_at: z.iso.datetime({ offset: true }) });

/**
 * Time he didn't track: a finished session from start to end. The words follow as a PATCH, which summarises it like
 * any session. Refused when it overlaps another of his sessions (the reports would count that time twice); sessions
 * Saxi filed from the PC make room instead.
 */
export async function POST(request: Request) {
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const parsed = Create.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Bad request" }, { status: 400 });
  const start = new Date(parsed.data.started_at).toISOString();
  const end = new Date(parsed.data.ended_at).toISOString();
  if (end <= start) return Response.json({ error: "The end has to be after the start" }, { status: 400 });
  if (Date.parse(end) > Date.now() + 60_000) return Response.json({ error: "That's still in the future" }, { status: 400 });
  if (Date.parse(end) - Date.parse(start) > 16 * 3_600_000) return Response.json({ error: "That's over 16 hours. Add it as two sessions." }, { status: 400 });

  const { data: clash, error: clashError } = await supabase.from("time_sessions").select("title, started_at, ended_at").eq("auto", false)
    .lt("started_at", end).or(`ended_at.is.null,ended_at.gt."${start}"`).limit(1).maybeSingle();
  if (clashError) return oops("time/sessions", clashError);
  if (clash) {
    const what = clash.title ? `“${clash.title}”` : "another session";
    return Response.json({ error: `That overlaps ${what} (${timeOfDay(clash.started_at)} – ${clash.ended_at ? timeOfDay(clash.ended_at) : "now"})` }, { status: 409 });
  }
  try {
    await clearAuto(supabase, start, end);
  } catch (e) {
    return oops("time/sessions", e);
  }
  const { data, error } = await supabase.from("time_sessions").insert({ started_at: start, ended_at: end }).select(SESSION_COLUMNS).single();
  if (error) return oops("time/sessions", error);
  return Response.json({ session: data });
}

/**
 * The running session, finished sessions started since ?from=<ISO time>, every project with its lifetime tracked
 * seconds (names, the picker, and colours: the most-used projects get the hues), and automatic tracking: whether it's
 * on and when the PC was last seen, and the stretch it's in that isn't filed yet. Loading also files what has settled.
 */
export async function GET(request: Request) {
  const supabase = await createClient();
  const userId = await getUserId(supabase);
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const from = new URL(request.url).searchParams.get("from") ?? "";
  if (Number.isNaN(Date.parse(from))) return Response.json({ error: "from must be an ISO time" }, { status: 400 });

  const [running, sessions, projects, totals, settings, latest] = await Promise.all([
    supabase.from("time_sessions").select(RUNNING_COLUMNS).is("ended_at", null).maybeSingle(),
    supabase.from("time_sessions").select(SESSION_COLUMNS).not("ended_at", "is", null).gte("started_at", from)
      .order("started_at", { ascending: false }).limit(2000),
    supabase.from("projects").select("id, name, status").order("name"),
    supabase.from("project_time_totals").select("project_id, seconds"),
    supabase.from("settings").select("tracking_paused_until, activity_filed_until, tracking_seen_at, tracking_device, tracking_screen").maybeSingle(),
    supabase.from("activity").select("device, app, title, started_at, ended_at").order("ended_at", { ascending: false }).limit(500),
  ]);
  const error = running.error ?? sessions.error ?? projects.error ?? totals.error ?? settings.error ?? latest.error;
  if (error) return oops("time/sessions", error);
  const lifetime = new Map((totals.data ?? []).map((t) => [t.project_id, Number(t.seconds)]));

  const now = Date.now();
  const filedUntil = settings.data?.activity_filed_until ? Date.parse(settings.data.activity_filed_until) : 0;
  const pending = (latest.data ?? []).filter((e) => Date.parse(e.ended_at) > filedUntil);
  const { witnessing, settled } = unfiled(pending, now);
  if (settled) after(() => fileActivity(userId).catch((e) => console.error("fileActivity", e)));
  const last = latest.data?.[0];
  return Response.json({
    running: running.data,
    sessions: sessions.data,
    projects: (projects.data ?? []).map((p) => ({ ...p, seconds: lifetime.get(p.id) ?? 0 })),
    tracking: {
      paused_until: settings.data?.tracking_paused_until ?? null,
      device: settings.data?.tracking_device ?? last?.device ?? null,
      last_seen: settings.data?.tracking_seen_at ?? last?.ended_at ?? null,      // the watcher's last check-in
      screen: settings.data?.tracking_screen ?? true,
      witnessing,
      filing: settled,
    },
  });
}
