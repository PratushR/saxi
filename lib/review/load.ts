// Loads one week (or a month) for the review, and builds and stores it. Service role, so every query filters by user.
import type { SupabaseClient } from "@supabase/supabase-js";
import { BACK_DAYS, lastTouched } from "@/lib/dashboard";
import { addDays, dayStart, daysBetween } from "@/lib/time";
import { secondsByProject, type Session } from "@/lib/timer/session";
import { buildReview, type ReviewContent, type WeekInput } from "./build";

export async function loadWeek(db: SupabaseClient, userId: string, start: string, end: string, staleAfter = 7): Promise<WeekInput> {
  const [from, to] = [dayStart(start).toISOString(), dayStart(addDays(end, 1)).toISOString()];
  const back = addDays(end, -BACK_DAYS);
  const [events, projects, touchedEvents, sessions, open, meetings, entries, settings] = await Promise.all([
    db.from("events").select("occurred_on, type, text, project_id, item_id, meta").eq("user_id", userId)
      .gte("occurred_on", start).lte("occurred_on", end).order("occurred_on").order("created_at").limit(2000),
    db.from("projects").select("id, name, status").eq("user_id", userId),
    // These two newest first: the API hands out 1,000 rows at most, whatever the limit, and the newest are the ones that count.
    db.from("events").select("occurred_on, type, project_id").eq("user_id", userId).not("project_id", "is", null)
      .gte("occurred_on", back).lte("occurred_on", end).order("occurred_on", { ascending: false }).limit(5000),
    db.from("time_sessions").select("started_at, ended_at, project_id").eq("user_id", userId)
      .gte("started_at", dayStart(back).toISOString()).lt("started_at", to).not("ended_at", "is", null)
      .order("started_at", { ascending: false }).limit(5000),
    db.from("items").select("id, title, kind, due_date, committed_to, times_pushed, decided_pushes, parent_id")
      .eq("user_id", userId).eq("status", "open").limit(2000),
    db.from("calendar_events").select("starts_at, title, all_day").eq("user_id", userId)
      .gte("starts_at", to).lt("starts_at", dayStart(addDays(end, 15)).toISOString()).order("starts_at"),
    db.from("entries").select("entry_day").eq("user_id", userId).in("status", ["applied", "answered"])
      .gte("entry_day", start).lte("entry_day", end),
    db.from("settings").select("disconnect_days").eq("user_id", userId).maybeSingle(),
  ]);
  for (const r of [events, projects, touchedEvents, sessions, open, meetings, entries, settings]) if (r.error) throw r.error;

  const week = Array.from({ length: daysBetween(start, end) + 1 }, (_, i) => addDays(start, i));
  const inWeek = ((sessions.data ?? []) as Session[]).filter((s) => s.started_at >= from || (s.ended_at ?? "") > from);
  return {
    start, end,
    events: events.data ?? [],
    projects: projects.data ?? [],
    touched: lastTouched(touchedEvents.data ?? [], (sessions.data ?? []) as Session[]),
    time: secondsByProject(inWeek, week),
    open: open.data ?? [],
    meetings: meetings.data ?? [],
    debriefDays: new Set((entries.data ?? []).map((e) => e.entry_day)).size,
    staleAfter,
    off: settings.data?.disconnect_days ?? [],
  };
}

/** Builds the week ending `end` and stores it (a rebuild keeps a written take from /review). */
export const storeWeek = (db: SupabaseClient, userId: string, end: string, staleAfter = 7) =>
  store(db, userId, "week", addDays(end, -6), end, staleAfter);

/** Builds the month starting `start` (its 1st) and stores it (Upgrades A9). Picks are the week's job, so a month has none. */
export const storeMonth = (db: SupabaseClient, userId: string, start: string, staleAfter = 7) =>
  store(db, userId, "month", start, addDays(`${addDays(start, 32).slice(0, 7)}-01`, -1), staleAfter);

async function store(db: SupabaseClient, userId: string, period: "week" | "month", start: string, end: string, staleAfter: number): Promise<{ id: string; content: ReviewContent }> {
  const built = buildReview(await loadWeek(db, userId, start, end, staleAfter));
  const content: ReviewContent = { ...built, ...(period === "month" && { picks: [] }), built_at: new Date().toISOString() };
  const { data: old } = await db.from("reviews").select("content").eq("user_id", userId).eq("period", period).eq("period_start", start).maybeSingle();
  const narrative = (old?.content as ReviewContent | undefined)?.narrative;
  const { data, error } = await db.from("reviews").upsert({
    user_id: userId, period, period_start: start, period_end: end,
    content: narrative ? { ...content, narrative } : content, updated_at: new Date().toISOString(),
  }, { onConflict: "user_id,period,period_start" }).select("id").single();
  if (error) throw error;
  return { id: data.id, content };
}
