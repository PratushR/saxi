import { feedbackState, shouldAsk, shouldAskReview } from "@/lib/feedback";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getUserId } from "@/lib/supabase/server";
import { isDown, listIntegrations } from "@/lib/integrations";
import { addDays, dayStart, daysBetween, localDay, weekStart } from "@/lib/time";
import { secondsPerDay, type Session } from "@/lib/timer/session";
import { oops } from "@/lib/oops";

/**
 * What the Today screen adds to the tasks it gets from /api/tasks: today's meetings, this week's receipts and tracked
 * time, the latest weekly review (until the Wednesday after it, like its picks), the day of the last capture (for the catch-up line),
 * any feed that's down (the banner), and whether to ask how Saxi is going (lib/feedback.ts).
 */
export async function GET() {
  const supabase = await createClient();
  const userId = await getUserId(supabase);
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const today = localDay();
  const monday = weekStart(today);
  const now = new Date();
  const weekAgo = dayStart(addDays(today, -6)).toISOString();
  const admin = createAdminClient();
  const [meetings, done, sessions, review, last, feeds, first, goals, recent, asked] = await Promise.all([
    supabase.from("calendar_events").select("id, title, starts_at, ends_at, all_day, location")
      .gte("starts_at", dayStart(today).toISOString()).lt("starts_at", dayStart(addDays(today, 1)).toISOString()).order("starts_at"),
    supabase.from("events").select("id", { count: "exact", head: true }).eq("type", "done").gte("occurred_on", monday).lte("occurred_on", today),
    supabase.from("time_sessions").select("started_at, ended_at").gte("started_at", dayStart(addDays(monday, -1)).toISOString()),
    supabase.from("reviews").select("id, period_end, content->>headline").eq("period", "week").gte("period_end", addDays(today, -3))
      .order("period_end", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("entries").select("created_at").neq("status", "archived").order("created_at", { ascending: false }).limit(1).maybeSingle(),
    listIntegrations(admin, userId),
    supabase.from("entries").select("created_at").order("created_at").limit(1).maybeSingle(),
    supabase.from("items").select("id", { count: "exact", head: true }).eq("kind", "goal").eq("status", "open"),
    // The days of the last 7 they used Saxi on: a recording, a session or a note.
    Promise.all([
      supabase.from("entries").select("at:created_at").gte("created_at", weekAgo).limit(200),
      supabase.from("time_sessions").select("at:started_at").gte("started_at", weekAgo).limit(500),
      supabase.from("notes").select("at:updated_at").gte("updated_at", weekAgo).limit(200),
    ]),
    feedbackState(admin, userId, now).catch(() => null),      // never in the way of Today
  ]);
  const error = meetings.error ?? done.error ?? sessions.error ?? review.error ?? last.error;
  if (error) return oops("today", error);
  const days = first.data ? Math.floor((now.getTime() - Date.parse(first.data.created_at)) / 86_400_000) : 0;
  const activeDays = new Set(recent.flatMap((r) => r.data ?? []).map((r) => localDay(new Date(r.at)))).size;
  const week = Array.from({ length: 7 }, (_, i) => addDays(monday, i)).filter((d) => d <= today);
  return Response.json({
    today,
    meetings: meetings.data,
    week: { done: done.count ?? 0, seconds: Math.round(secondsPerDay((sessions.data ?? []) as Session[], week).reduce((a, b) => a + b, 0)) },
    review: review.data ?? null,
    lastCapture: last.data ? localDay(new Date(last.data.created_at)) : null,
    // Upgrades A10: after a week of use and while no goal is open, Tasks offers the goals interview.
    goalsOffer: Boolean(first.data && daysBetween(localDay(new Date(first.data.created_at)), today) >= 7 && !goals.count),
    // Null: don't ask now. `review`: a Good would be followed by "share a line on saxi.me?" (the screen knows before the
    // tap). `words`: Fine and Good offer a few words half the time, and only say thanks otherwise.
    feedback: asked && shouldAsk({ days, activeDays, lastAskedAt: asked.lastAskedAt }, now)
      ? { review: shouldAskReview({ rating: "good", days, ...asked }, now), words: Math.random() < 0.5 } : null,
    down: feeds.filter(isDown).map((f) => ({ provider: f.provider, error: f.error, last_synced_at: f.last_synced_at })),
  });
}
