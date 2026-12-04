// Feedback and reviews (DEPLOY_PLAN §3.9). The question "How is Saxi going?" shows in Quest → Tasks for people who
// use Saxi often, about 4 times a week at most; an answer may carry a few words. A Good from someone 14 or more days
// in is followed, once a month at most, by "share a line on saxi.me?". What they share waits for the owner's Yes.
// Real users only, their words as written, no reward for it, and theirs to remove at any time.
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendEmail } from "@/lib/email";

export type Rating = "bad" | "fine" | "good";

const HOUR = 3_600_000;
export const ASK_GAP_MS = 36 * HOUR;                          // a day and a half between questions: 4 a week at most
export const REVIEW_GAP_MS = 30 * 24 * HOUR;
export const OFTEN_DAYS = 3;                                  // active on 3 of the last 7 days
export const REVIEW_AFTER_DAYS = 14;

/** Should the question show now? `days`: since their first recording; `activeDays`: of the last 7. */
export function shouldAsk(s: { days: number; activeDays: number; lastAskedAt: string | null }, now: Date): boolean {
  return s.days >= OFTEN_DAYS && s.activeDays >= OFTEN_DAYS && (!s.lastAskedAt || now.getTime() - Date.parse(s.lastAskedAt) >= ASK_GAP_MS);
}

/** After this answer, should Saxi ask for a line to show on saxi.me? */
export function shouldAskReview(s: { rating: Rating | null; days: number; hasReview: boolean; lastReviewAskAt: string | null }, now: Date): boolean {
  return s.rating === "good" && s.days >= REVIEW_AFTER_DAYS && !s.hasReview
    && (!s.lastReviewAskAt || now.getTime() - Date.parse(s.lastReviewAskAt) >= REVIEW_GAP_MS);
}

/** What the two rules need to know about a person: when they were last asked, and whether a review of theirs exists. */
export async function feedbackState(db: SupabaseClient, userId: string, now = new Date()) {
  const [recent, review] = await Promise.all([
    db.from("feedback").select("created_at, asked_review").eq("user_id", userId).gte("created_at", new Date(now.getTime() - REVIEW_GAP_MS).toISOString())
      .order("created_at", { ascending: false }).limit(60),
    db.from("testimonials").select("user_id").eq("user_id", userId).maybeSingle(),
  ]);
  if (recent.error ?? review.error) throw recent.error ?? review.error;
  return {
    lastAskedAt: (recent.data[0]?.created_at as string | undefined) ?? null,
    lastReviewAskAt: (recent.data.find((r) => r.asked_review)?.created_at as string | undefined) ?? null,
    hasReview: Boolean(review.data),
  };
}

/** Whole days since their first recording or typed entry; 0 when there is none. */
export async function daysIn(db: SupabaseClient, userId: string, now = new Date()): Promise<number> {
  const first = await db.from("entries").select("created_at").eq("user_id", userId).order("created_at").limit(1).maybeSingle();
  if (first.error) throw first.error;
  return first.data ? Math.floor((now.getTime() - Date.parse(first.data.created_at)) / (24 * HOUR)) : 0;
}

/** An answer (or a closed question: rating null). Returns the row's id, for the words, and whether to ask for a review. */
export async function recordFeedback(db: SupabaseClient, userId: string, rating: Rating | null, now = new Date()): Promise<{ id: string; review: boolean }> {
  const [days, state] = await Promise.all([daysIn(db, userId, now), feedbackState(db, userId, now)]);
  const ask = shouldAskReview({ rating, days, ...state }, now);
  const row = await db.from("feedback").insert({ user_id: userId, rating, asked_review: ask, created_at: now.toISOString() }).select("id").single();
  if (row.error) throw row.error;
  return { id: row.data.id, review: ask };
}

/** The few words that go with an answer of theirs. False: no such answer. */
export async function addWords(db: SupabaseClient, userId: string, id: string, words: string): Promise<boolean> {
  const r = await db.from("feedback").update({ words }).eq("id", id).eq("user_id", userId).select("id").maybeSingle();
  if (r.error) throw r.error;
  return Boolean(r.data);
}

/** Their words for saxi.me, with the name to show. Waits for the owner's Yes; sending again replaces it and waits again. */
export async function submitReview(db: SupabaseClient, userId: string, words: string, name: string, now = new Date()) {
  const r = await db.from("testimonials").upsert({ user_id: userId, words, name, status: "pending", consented_at: now.toISOString(), decided_at: null });
  if (r.error) throw r.error;
  // The real link first, their words quoted under it: a line they wrote can't pass for Saxi's own (W5).
  const quoted = words.split("\n").map((l) => `> ${l}`).join("\n");
  await sendEmail("hello@saxi.me", "A review to approve", `Yes or No: https://app.saxi.me/settings#reviews\n\nWhat they wrote, as ${name.replace(/\s+/g, " ")}:\n\n${quoted}`)
    .catch((e) => console.error("review email", e));
}

export const isAdmin = async (db: SupabaseClient, userId: string) =>
  Boolean((await db.from("user_roles").select("role").eq("user_id", userId).eq("role", "admin").maybeSingle()).data);

/** What Settings shows: their own review if they sent one, and, for the owner, the ones waiting for a Yes or No. */
export async function loadReviews(db: SupabaseClient, userId: string) {
  const [mine, admin] = await Promise.all([
    db.from("testimonials").select("words, name, status").eq("user_id", userId).maybeSingle(),
    isAdmin(db, userId),
  ]);
  if (mine.error) throw mine.error;
  if (!admin) return { mine: mine.data, pending: [] };
  const pending = await db.from("testimonials").select("user_id, words, name, created_at").eq("status", "pending").order("created_at");
  if (pending.error) throw pending.error;
  return { mine: mine.data, pending: pending.data };
}

/** The owner's Yes or No. False: not an admin, or nothing is waiting from that person. */
export async function decideReview(db: SupabaseClient, adminId: string, userId: string, approve: boolean, now = new Date()): Promise<boolean> {
  if (!(await isAdmin(db, adminId))) return false;
  const r = await db.from("testimonials").update({ status: approve ? "approved" : "declined", decided_at: now.toISOString() })
    .eq("user_id", userId).eq("status", "pending").select("user_id").maybeSingle();
  if (r.error) throw r.error;
  return Boolean(r.data);
}
