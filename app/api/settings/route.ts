import { createHash } from "node:crypto";
import { z } from "zod";
import { billingMode } from "@/lib/billing/dodo";
import { listIntegrations } from "@/lib/integrations";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getUserId } from "@/lib/supabase/server";
import { currentUser } from "@/lib/request-user";
import { JOBS } from "@/lib/tick/run";
import { oops } from "@/lib/oops";

const COLUMNS = "timezone, morning_brief_at, debrief_nudge_at, weekly_review_dow, weekly_review_at, auto_apply_high_confidence, audio_retention_days, stale_after_days, tracking_seen_at, tracking_device, disconnect_days, sort_day, brief, brief_at, breaks_on, break_after_min, break_min, about, order_on";

/**
 * Everything Settings shows: the nudge times and other choices, each feed's health (never its secret), the devices
 * with reminders on, and the System panel: per tick job its last run and last error, the last nudges, the PC watcher.
 */
export async function GET() {
  const supabase = await createClient();
  const userId = await getUserId(supabase);
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const admin = createAdminClient();
  const [settings, devices, runs, nudges, feeds, projects, tick] = await Promise.all([
    supabase.from("settings").select(COLUMNS).maybeSingle(),
    supabase.from("push_subscriptions").select("endpoint, device, created_at, last_sent_at").order("created_at"),
    supabase.from("job_runs").select("job, ok, stats, error, started_at").order("id", { ascending: false }).limit(400),
    supabase.from("nudges_log").select("kind, day, title, sent, sent_at").order("sent_at", { ascending: false }).limit(6),
    listIntegrations(admin, userId),
    supabase.from("projects").select("id, name").eq("status", "active").order("name"),
    admin.from("tick_runs").select("started_at").order("id", { ascending: false }).limit(1).maybeSingle(),   // server-only table
  ]);
  const error = settings.error ?? devices.error ?? runs.error ?? nudges.error ?? projects.error;
  if (error) return oops("settings", error);
  const jobs = JOBS.map((job) => {
    const mine = (runs.data ?? []).filter((r) => r.job === job);
    return { job, last: mine[0] ?? null, lastError: mine.find((r) => !r.ok) ?? null };
  });
  return Response.json({
    settings: settings.data,
    owner: Boolean(currentUser()?.owner) && billingMode() !== "off",   // off: a copy someone else runs, and the order speaks of videos                      // who is offered the switch for the order (order_on)
    // A device is named by a hash of its endpoint: enough to tell "this phone" apart, without sending the endpoint around.
    devices: (devices.data ?? []).map((d) => ({ id: createHash("sha256").update(d.endpoint).digest("hex").slice(0, 16), device: d.device, created_at: d.created_at, last_sent_at: d.last_sent_at })),
    feeds: feeds.map((f) => ({ provider: f.provider, fails: f.fails, error: f.error, last_synced_at: f.last_synced_at, meta: publicMeta(f.provider, f.meta) })),
    jobs,
    tick_at: tick.data?.started_at ?? null,                    // jobs with nothing to do leave no row, so this is the tick's own
    nudges: nudges.data,
    projects: projects.data,                                   // for mapping Trello boards to projects
  });
}

/** What Settings may show of a feed's meta: names and counts, never cursors. */
function publicMeta(provider: string, meta: Record<string, unknown>) {
  if (provider === "calendar") return { name: meta.name, events: meta.events };
  const m = meta as { member?: { username: string; name: string }; boards?: { id: string; name: string; done_lists: string[]; project_id: string | null }[] };
  return { member: m.member ? { username: m.member.username, name: m.member.name } : null, boards: m.boards ?? [] };
}

const Clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:00)?$/, "HH:MM");
/** An IANA zone this server knows ("Europe/London"). */
const Zone = z.string().max(64).refine((tz) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } }, "Unknown time zone");
const Patch = z.strictObject({
  timezone: Zone.optional(),
  morning_brief_at: Clock.nullable().optional(),
  debrief_nudge_at: Clock.nullable().optional(),
  weekly_review_dow: z.number().int().min(0).max(6).optional(),
  weekly_review_at: Clock.nullable().optional(),
  auto_apply_high_confidence: z.boolean().optional(),
  audio_retention_days: z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(365)]).nullable().optional(),
  stale_after_days: z.number().int().min(3).max(60).optional(),
  breaks_on: z.boolean().optional(),
  break_after_min: z.number().int().min(15).max(180).optional(),
  break_min: z.number().int().min(2).max(30).optional(),
  disconnect_days: z.array(z.number().int().min(0).max(6)).max(7).transform((d) => [...new Set(d)].sort()).optional(),
  sort_day: z.number().int().min(0).max(6).optional(),
  about: z.string().max(1000).optional(),
  order_on: z.boolean().optional(),                            // their weekly goal comes first (lib/order.ts)
});

/** Changes some of the choices; a null time switches that nudge off. */
export async function PATCH(request: Request) {
  const supabase = await createClient();
  const userId = await getUserId(supabase);
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const body = Patch.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: body.error.issues[0]?.message ?? "Bad request" }, { status: 400 });
  const { data, error } = await supabase.from("settings").update(body.data).eq("user_id", userId).select(COLUMNS).single();
  if (error) return oops("settings", error);
  return Response.json({ settings: data });
}
