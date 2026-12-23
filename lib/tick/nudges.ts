// The tick's nudges job: load what the rules need, decide (lib/nudges.ts), claim each nudge in nudges_log (so two
// ticks never send one twice), then push it to every subscribed device, or to the ones it is for.
import type { SupabaseClient } from "@supabase/supabase-js";
import { dueNudges, reviewWeek, WORKED, type NudgeKind, type NudgeState, type OrderState } from "@/lib/nudges";
import { isPiece, isWon, orderOf, stepOn, toldDone, type PickRow, type Piece } from "@/lib/order";
import { pushTo } from "@/lib/push";
import { needsDecision } from "@/lib/tasks";
import { addDays, dayOfWeek, dayStart, localDay, overlapSeconds, zonedTime } from "@/lib/time";

export type Settings = {
  user_id: string;
  morning_brief_at: string | null;
  debrief_nudge_at: string | null;
  weekly_review_dow: number | null;
  weekly_review_at: string | null;
  stale_after_days: number | null;
  audio_retention_days: number | null;
  disconnect_days: number[] | null;
  order_on: boolean;
  tracking_seen_at: string | null;
  tracking_paused_until: string | null;
};

const SEEN_MS = 3 * 86_400_000;

/**
 * When they sat down at the computer today, null before that: the start of the first window that ended after 01:00.
 * Undefined when there is nothing to go by, so their morning time counts: no computer linked, none seen for 3 days,
 * tracking paused or off (a paused watcher still checks in, with no windows), or a window from before 04:00: they
 * worked through the night, and carrying on isn't sitting down.
 */
async function satDown(db: SupabaseClient, s: Settings, now: Date): Promise<Date | null | undefined> {
  const seen = s.tracking_seen_at !== null && now.getTime() - Date.parse(s.tracking_seen_at) < SEEN_MS;
  const paused = s.tracking_paused_until !== null && !(Date.parse(s.tracking_paused_until) <= now.getTime());   // "infinity" (off) is no date
  if (!seen || paused) return undefined;
  const today = localDay(now);
  // By ended_at, as its index is (activity_user_ended): this reads one row, not the day's thousands.
  const first = await db.from("activity").select("started_at").eq("user_id", s.user_id).gt("ended_at", zonedTime(today, 1).toISOString())
    .order("ended_at").limit(1).maybeSingle();
  if (first.error) throw first.error;
  if (!first.data) return null;
  const at = new Date(first.data.started_at);
  return at < dayStart(today) ? undefined : at;
}

/** What the order's one line needs, for an account that switched it on; undefined without an open weekly goal. */
async function loadOrder(db: SupabaseClient, s: Settings, now: Date, lastEntry?: string): Promise<OrderState | undefined> {
  const u = s.user_id, today = localDay(now), from = addDays(today, -13);   // the last 14 days, as Tasks takes them
  const open = () => db.from("items").select("id, title, notes, project_id, parent_id, kind, status, due_date, repeat, started_at")
    .eq("user_id", u).eq("status", "open");
  const goals = await open().eq("kind", "goal");
  if (goals.error) throw goals.error;
  const order = orderOf(goals.data as Piece[]);
  if (!order) return undefined;

  const before = dayStart(addDays(today, dayOfWeek(today) === 1 ? -3 : -1));   // the weekday before; a Monday takes the weekend along
  const [tasks, picks, sessions, ticked, said, satAt, waiting] = await Promise.all([
    open().eq("project_id", order.project_id),
    db.from("focus").select("day, rank, item_id").eq("user_id", u).gte("day", from),
    db.from("time_sessions").select("started_at, ended_at, item:items(title)").eq("user_id", u).eq("project_id", order.project_id)
      .or(`ended_at.is.null,ended_at.gt."${before.toISOString()}"`),
    db.from("items").select("title, kind, completed_at").eq("user_id", u).eq("project_id", order.project_id).eq("status", "done")
      .gt("completed_at", before.toISOString()),
    db.from("nudges_log").select("title, body").eq("user_id", u).gte("day", from).order("day"),
    satDown(db, s, now),
    db.from("entries").select("extraction").eq("user_id", u).eq("status", "needs_review").gte("created_at", dayStart(addDays(today, -6)).toISOString()),
  ]);
  for (const r of [tasks, picks, sessions, ticked, said, waiting]) if (r.error) throw r.error;
  // Said, and only the tap on Apply is missing: naming it again would be news they gave Saxi themselves.
  const told = toldDone(waiting.data ?? []);

  // Only a recording or a publishing counts: a course, code or an outline in the same project says nothing about the
  // video. The order itself, ticked, says that all of it is out.
  const on = (sessions.data ?? []).filter((x) => isPiece((x.item as unknown as { title: string } | null)?.title ?? ""))
    .map((x) => ({ start: new Date(x.started_at), end: x.ended_at ? new Date(x.ended_at) : now }));
  const minutes = (a: Date, b: Date) => on.reduce((n, x) => n + overlapSeconds(x.start, x.end, a, b), 0) / 60;
  const ticks = (ticked.data ?? []).filter((t) => t.kind === "goal" || isPiece(t.title)).map((t) => t.completed_at);
  const word = Math.max(...[lastEntry, ...ticks].map((t) => (t ? Date.parse(t) : 0)));
  return {
    won: isWon(order, today) || told.has(order.id),
    stepOn: (day) => {
      const step = stepOn(tasks.data as Piece[], order, picks.data as PickRow[], day);
      return step && told.has(step.id) ? null : step;
    },
    satAt,
    onIt: minutes(dayStart(today), now),
    unsaid: minutes(before, dayStart(today)) >= WORKED && word <= Math.max(...on.map((x) => x.end.getTime())),
    said: said.data ?? [],
  };
}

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
    // One of its reads didn't answer: its two lines stay out, and everything else still goes.
    order: s.order_on ? await loadOrder(db, s, now, entries.data?.[0]?.created_at).catch((e): OrderState => {
      console.error("tick nudges: the order couldn't be read:", (e as { message?: string } | null)?.message ?? e);
      return { won: true, stepOn: () => null, onIt: 0, unsaid: false, said: [] };
    }) : undefined,
  };
}

/** Which devices a line is for, by the name they registered under ("Windows · Chrome", "iPhone · Saxi app"). */
const DEVICES = { computer: /Windows|Mac|Linux/, phone: /Android|iPhone/ };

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
    const message = { title: n.title, body: n.body, url: n.url, tag: n.kind, ...(n.to === "computer" && { stay: true }) };
    const r = await pushTo(db, s.user_id, message, n.kind === "review" ? 12 * 3600 : 2 * 3600, n.to && DEVICES[n.to]);
    await db.from("nudges_log").update({ sent: r.sent }).eq("id", claim.data.id);
    out.push({ kind: n.kind, sent: r.sent, gone: r.gone, failed: r.failed });
    if (r.failed && !r.sent) throw new Error(`The ${n.kind} nudge didn't go through: ${r.errors.join("; ")}`);
  }
  return { nudges: out };
}
