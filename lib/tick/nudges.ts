// The tick's nudges job: load what the rules need, decide (lib/nudges.ts), claim each nudge in nudges_log (so two
// ticks never send one twice), then push it to every subscribed phone.
import type { SupabaseClient } from "@supabase/supabase-js";
import { dueNudges, reviewWeek, type NudgeKind, type NudgeState } from "@/lib/nudges";
import { pushTo } from "@/lib/push";
import { needsDecision } from "@/lib/tasks";
import { addDays, dayStart, localDay } from "@/lib/time";

export type Settings = {
  user_id: string;
  morning_brief_at: string | null;
  debrief_nudge_at: string | null;
  weekly_review_dow: number | null;
  weekly_review_at: string | null;
  stale_after_days: number | null;
  audio_retention_days: number | null;
  disconnect_days: number[] | null;
};

export async function loadNudgeState(db: SupabaseClient, s: Settings, now: Date): Promise<NudgeState> {
  const today = localDay(now), yesterday = addDays(today, -1);
  const [log, entries, picks, open, meetings, review, month] = await Promise.all([
    db.from("nudges_log").select("kind, day, body, sent").eq("user_id", s.user_id).in("day", [yesterday, today]),
    db.from("entries").select("created_at").eq("user_id", s.user_id).neq("status", "archived")
      .order("created_at", { ascending: false }).limit(1),
    db.from("focus").select("item_id").eq("user_id", s.user_id).eq("day", today),
    db.from("items").select("id, title, kind, due_date, times_pushed, decided_pushes, parent_id, status")
      .eq("user_id", s.user_id).eq("status", "open").limit(2000),
    db.from("calendar_events").select("id").eq("user_id", s.user_id).eq("all_day", false)
      .gte("starts_at", dayStart(today).toISOString()).lt("starts_at", dayStart(addDays(today, 1)).toISOString()),
    db.from("reviews").select("id").eq("user_id", s.user_id).eq("period", "week").eq("period_start", reviewWeek(today).start).maybeSingle(),
    db.from("reviews").select("id").eq("user_id", s.user_id).eq("period", "month").eq("period_start", `${yesterday.slice(0, 7)}-01`).maybeSingle(),
  ]);
  for (const r of [log, entries, picks, open, meetings, review, month]) if (r.error) throw r.error;

  const lastDay = entries.data?.[0] ? localDay(new Date(entries.data[0].created_at)) : null;
  const picked = new Set((picks.data ?? []).map((p) => p.item_id));
  const tops = (open.data ?? []).filter((t) => !t.parent_id);
  return {
    now,
    times: {
      morning: s.morning_brief_at, evening: s.debrief_nudge_at,
      review: s.weekly_review_at ? { dow: s.weekly_review_dow ?? 0, at: s.weekly_review_at } : null,
    },
    sent: (log.data ?? []).filter((r) => r.day === today).map((r) => r.kind as NudgeKind),
    saidYesterday: log.data?.find((r) => r.day === yesterday && r.kind === "morning" && r.sent)?.body,   // sent = devices it reached
    enteredToday: lastDay === today,
    lastEntryDay: lastDay === today ? null : lastDay,
    picks: picked.size,
    dueToday: tops.filter((t) => t.due_date === today && !picked.has(t.id)).length,
    meetings: meetings.data?.length ?? 0,
    promises: tops.filter((t) => t.kind === "commitment" && t.due_date && t.due_date >= today && t.due_date <= addDays(today, 7))
      .sort((a, b) => a.due_date!.localeCompare(b.due_date!)).map((t) => ({ title: t.title, due: t.due_date! })),
    slipping: tops.filter((t) => t.times_pushed - t.decided_pushes >= 3 && needsDecision(t, today))
      .sort((a, b) => b.times_pushed - a.times_pushed).map((t) => ({ title: t.title, times: t.times_pushed })),
    reviewReady: Boolean(review.data),
    monthReady: Boolean(month.data),
    off: s.disconnect_days ?? [],
  };
}

/** Null when no phone has reminders on (nothing to decide); otherwise what went out. */
export async function sendNudges(db: SupabaseClient, s: Settings, now = new Date()) {
  const { count, error } = await db.from("push_subscriptions").select("endpoint", { count: "exact", head: true }).eq("user_id", s.user_id);
  if (error) throw error;
  if (!count) return null;
  const due = dueNudges(await loadNudgeState(db, s, now));
  const out: { kind: NudgeKind; sent: number; gone: number; failed: number }[] = [];
  for (const n of due) {
    const claim = await db.from("nudges_log").insert({ user_id: s.user_id, kind: n.kind, day: localDay(now), title: n.title, body: n.body, url: n.url })
      .select("id").single();
    if (claim.error) {
      if (claim.error.code === "23505") continue;                 // another tick sent it already
      throw claim.error;
    }
    const r = await pushTo(db, s.user_id, { title: n.title, body: n.body, url: n.url, tag: n.kind }, n.kind === "review" ? 12 * 3600 : 2 * 3600);
    await db.from("nudges_log").update({ sent: r.sent }).eq("id", claim.data.id);
    out.push({ kind: n.kind, sent: r.sent, gone: r.gone, failed: r.failed });
    if (r.failed && !r.sent) throw new Error(`The ${n.kind} nudge didn't go through: ${r.errors.join("; ")}`);
  }
  return { nudges: out };
}
