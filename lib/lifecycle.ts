// The emails that go out by themselves (DEPLOY_PLAN §3.7), only to people with "Tips and offers by email" on: the
// Privacy Policy sends tips with that consent and no other way. One feature a day in the first 7 days, skipping what
// they already use; "Your week" the morning after a weekly review nobody opened; one note after 7 quiet days.
// One a day at most per person, between 10:00 and 12:00 their time, each once (`email_sends`, keys `life:…`), each
// with a way to stop that needs no sign-in. Off unless LIFECYCLE_EMAILS=on.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendOnce, type Mail } from "@/lib/billing/notify";
import { featureEmail, quietEmail, weekEmail } from "@/lib/email";
import type { ReviewContent } from "@/lib/review/build";
import { addDays, dayOfWeek, dayStart, daysBetween, localDay, longDay, onDayAt } from "@/lib/time";

/** The first week's features, the most useful first. The last has nothing to check, so it always goes. */
export const FEATURES = ["debrief", "reminders", "tasks", "timer", "notes", "watcher", "timeline"] as const;
export type Feature = (typeof FEATURES)[number];

const APP = "https://app.saxi.me";
const WINDOW_MS = 2 * 3_600_000;                              // like a reminder: past 12:00 it waits for tomorrow
const DAY_MS = 86_400_000;
/** Tips sent to everyone in 24 hours. Resend's free plan stops at 100 a day, shared with sign-in codes: raise it with the plan. */
const dailyCap = () => Number(process.env.LIFECYCLE_DAILY_CAP) || 40;

// ── Stopping the emails without signing in: the link carries the person's id and a code only the server can make.
function code(userId: string): string {
  const secret = process.env.CRON_SECRET;
  if (!secret) throw new Error("CRON_SECRET must be set");
  return createHmac("sha256", secret).update(`unsubscribe:${userId}`).digest("hex").slice(0, 40);
}
export const unsubscribeUrl = (userId: string) => `${APP}/api/email/unsubscribe?u=${userId}&t=${code(userId)}`;
export function unsubscribeOk(userId: string, token: string): boolean {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(userId)) return false;
  const want = Buffer.from(code(userId));
  const got = Buffer.from(token);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** A tip as it goes out: the line that says why they get it and how to stop, and the headers behind a mail app's own Unsubscribe button. */
export function asTip(userId: string, m: Mail): Mail {
  const url = unsubscribeUrl(userId);
  return {
    subject: m.subject,
    text: `${m.text}\n\nYou're getting this because "Tips and offers by email" is on in your Saxi account. Stop these emails: ${url}`,
    headers: { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  };
}

export type LifeState = {
  day: number;                                                // local days since they agreed to the Terms; 0 = that day
  sent: string[];                                             // keys of the tips they've had
  used: Feature[];                                            // asked only in the first 7 days
  review: { end: string; opened: boolean; empty: boolean } | null;   // on the morning after the review day: the week that ended yesterday
  quietDays: number | null;                                   // days since they last did anything; null = never
};
export type Due = { kind: "feature"; feature: Feature; key: string } | { kind: "week" | "quiet"; key: string };

/** Which tip is due today, if any. Pure: lifecycleEmails loads the state and sends. */
export function dueEmail(s: LifeState): Due | null {
  if (s.day >= 1 && s.day <= 7) {
    const feature = FEATURES.find((f) => !s.used.includes(f) && !s.sent.includes(`life:feature:${f}`));
    if (feature) return { kind: "feature", feature, key: `life:feature:${feature}` };
  }
  const r = s.review;
  if (r && !r.opened && !r.empty && !s.sent.includes(`life:week:${r.end}`)) return { kind: "week", key: `life:week:${r.end}` };
  if (s.day > 7 && (s.quietDays ?? s.day) >= 7 && !s.sent.includes("life:quiet")) return { kind: "quiet", key: "life:quiet" };
  return null;
}

/** ponytail: a note a debrief made counts as "uses notes", so that person never gets the Hive email; tell them apart if it matters. */
async function usedFeatures(db: SupabaseClient, userId: string): Promise<Feature[]> {
  const rows = (table: string) => db.from(table).select("*", { count: "exact", head: true }).eq("user_id", userId);
  const answers = await Promise.all([
    rows("entries").in("kind", ["debrief", "catch_up"]),
    rows("push_subscriptions"),
    rows("items").eq("source", "manual"),
    rows("time_sessions").eq("auto", false),
    rows("notes"),
    rows("settings").not("tracking_seen_at", "is", null),
  ]);
  for (const a of answers) if (a.error) throw a.error;
  return FEATURES.filter((_, i) => (answers[i]?.count ?? 0) > 0);
}

/** Days since their last recording, note, session or task change; null when there is none. */
async function quietFor(db: SupabaseClient, userId: string, today: string): Promise<number | null> {
  const latest = async (table: string, column: string) => {
    const r = await db.from(table).select(column).eq("user_id", userId).order(column, { ascending: false }).limit(1).maybeSingle();
    if (r.error) throw r.error;
    const at = (r.data as Record<string, string> | null)?.[column];
    return at ? Date.parse(at) : 0;
  };
  const last = Math.max(...(await Promise.all([
    latest("entries", "created_at"), latest("notes", "updated_at"), latest("time_sessions", "started_at"), latest("items", "updated_at"),
  ])));
  return last ? daysBetween(localDay(new Date(last)), today) : null;
}

/** The tick's job, inside the person's own time zone (withUser). Null: nothing was due. */
export async function lifecycleEmails(db: SupabaseClient, s: { user_id: string; weekly_review_dow: number | null }, now: Date) {
  if (process.env.LIFECYCLE_EMAILS !== "on") return null;
  const today = localDay(now);
  const since = now.getTime() - onDayAt(today, "10:00").getTime();
  if (since < 0 || since >= WINDOW_MS) return null;
  const u = s.user_id;
  const [sends, consents] = await Promise.all([
    db.from("email_sends").select("key, sent_at").eq("user_id", u).like("key", "life:%"),
    db.from("consents").select("kind, granted, created_at").eq("user_id", u).in("kind", ["terms", "marketing"]).order("created_at"),
  ]);
  if (sends.error ?? consents.error) throw sends.error ?? consents.error;
  const agreed = consents.data.find((c) => c.kind === "terms" && c.granted);
  const tips = consents.data.filter((c) => c.kind === "marketing").at(-1)?.granted;     // their latest choice
  if (!agreed || !tips) return null;
  const dayBegan = dayStart(today).getTime();
  if (sends.data.some((r) => Date.parse(r.sent_at) >= dayBegan)) return null;            // one a day

  const state: LifeState = { day: daysBetween(localDay(new Date(agreed.created_at)), today), sent: sends.data.map((r) => r.key as string), used: [], review: null, quietDays: null };
  if (state.day >= 1 && state.day <= 7) state.used = await usedFeatures(db, u);
  let week: { start: string; end: string; content: ReviewContent } | null = null;
  if (dayOfWeek(today) === ((s.weekly_review_dow ?? 0) + 1) % 7) {
    const r = await db.from("reviews").select("period_start, period_end, opened_at, content").eq("user_id", u).eq("period", "week")
      .eq("period_end", addDays(today, -1)).maybeSingle();
    if (r.error) throw r.error;
    if (r.data) {
      const content = r.data.content as ReviewContent;
      week = { start: r.data.period_start, end: r.data.period_end, content };
      state.review = { end: r.data.period_end, opened: Boolean(r.data.opened_at), empty: !content.counts.done && content.counts.seconds < 60 };
    }
  }
  if (state.day > 7 && !state.sent.includes("life:quiet")) state.quietDays = await quietFor(db, u, today);

  const due = dueEmail(state);
  if (!due) return null;
  const out = await db.from("email_sends").select("key", { count: "exact", head: true }).like("key", "life:%").gte("sent_at", new Date(now.getTime() - DAY_MS).toISOString());
  if (out.error) throw out.error;
  if ((out.count ?? 0) >= dailyCap()) return { held: due.key };                          // tried again at the next tick, inside the window
  const build = (name: string) => asTip(u,
    due.kind === "feature" ? featureEmail(due.feature, name)
      : due.kind === "week" ? weekEmail(name, `${longDay(week!.start)} to ${longDay(week!.end)}`, week!.content.headline, week!.content.counts, (week!.content.picks ?? []).length)
        : quietEmail(name));
  return (await sendOnce(db, u, due.key, build, now)) ? { sent: due.key } : null;
}
