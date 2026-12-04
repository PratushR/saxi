// Feedback and reviews on the live project (W4, lib/feedback.ts), with throwaway people: an answer and its words; a
// Good 14 days in asks for a review, once; a review waits for an admin's Yes, and nobody else can give it; neither
// table can be read or written with a person's own sign-in. No email goes out (RESEND_API_KEY is unset while it
// runs). Skipped without .env keys.
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addWords, decideReview, feedbackState, loadReviews, recordFeedback, submitReview } from "@/lib/feedback";
import { createAdminClient } from "@/lib/supabase/admin";

try { process.loadEnvFile(".env"); } catch { /* no .env: suite is skipped */ }
const hasDb = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
const DAY = 86_400_000;

describe.skipIf(!hasDb)("feedback and reviews", () => {
  const admin = hasDb ? createAdminClient() : (null as never);
  const made: string[] = [];
  const resend = process.env.RESEND_API_KEY;

  /** A person whose first entry is `days` old. */
  const person = async (days: number) => {
    const email = `zz-fb-${crypto.randomUUID().slice(0, 8)}@example.com`;
    const u = await admin.auth.admin.createUser({ email, email_confirm: true, user_metadata: { timezone: "UTC", full_name: "Feedback Test" } });
    if (u.error) throw u.error;
    made.push(u.data.user.id);
    const e = await admin.from("entries").insert({ user_id: u.data.user.id, kind: "quick", source: "text", status: "archived", transcript: "zz feedback test", created_at: new Date(Date.now() - days * DAY - 60_000).toISOString() });
    if (e.error) throw e.error;
    return { id: u.data.user.id, email };
  };

  beforeAll(() => { delete process.env.RESEND_API_KEY; });
  afterAll(async () => {
    if (resend !== undefined) process.env.RESEND_API_KEY = resend;
    for (const id of made) await admin.auth.admin.deleteUser(id);
  });

  it("an answer, its words, and the review ask after a Good", { timeout: 60_000 }, async () => {
    const fresh = await person(5);
    const old = await person(20);
    expect((await recordFeedback(admin, fresh.id, "good")).review).toBe(false);        // 5 days in: no review ask

    const bad = await recordFeedback(admin, old.id, "bad");
    expect(bad.review).toBe(false);
    expect(await addWords(admin, old.id, bad.id, "The mic cut out twice.")).toBe(true);
    expect(await addWords(admin, fresh.id, bad.id, "not mine")).toBe(false);            // someone else's answer
    const good = await recordFeedback(admin, old.id, "good");
    expect(good.review).toBe(true);
    expect((await recordFeedback(admin, old.id, "good")).review).toBe(false);           // asked a moment ago
    expect((await recordFeedback(admin, old.id, null)).review).toBe(false);             // closed without answering

    const rows = await admin.from("feedback").select("rating, words, asked_review").eq("user_id", old.id).order("created_at");
    expect(rows.data).toEqual([
      { rating: "bad", words: "The mic cut out twice.", asked_review: false },
      { rating: "good", words: null, asked_review: true },
      { rating: "good", words: null, asked_review: false },
      { rating: null, words: null, asked_review: false },
    ]);
    const state = await feedbackState(admin, old.id);
    expect(state.hasReview).toBe(false);
    expect(Date.now() - Date.parse(state.lastAskedAt!)).toBeLessThan(60_000);
    expect(state.lastReviewAskAt).not.toBeNull();
  });

  it("a review waits for an admin's Yes, and is theirs to remove", { timeout: 60_000 }, async () => {
    const p = await person(20);
    const other = await person(20);
    const boss = await person(1);                               // a throwaway admin, never the real owner
    expect((await admin.from("user_roles").insert({ user_id: boss.id, role: "admin" })).error).toBeNull();

    await submitReview(admin, p.id, "Saxi keeps my week in one place.", "Feedback T.");
    expect(await loadReviews(admin, p.id)).toEqual({ mine: { words: "Saxi keeps my week in one place.", name: "Feedback T.", status: "pending" }, pending: [] });
    expect((await loadReviews(admin, other.id))).toEqual({ mine: null, pending: [] });  // not an admin: sees nobody's
    expect((await loadReviews(admin, boss.id)).pending.some((r) => r.user_id === p.id)).toBe(true);
    expect((await recordFeedback(admin, p.id, "good")).review).toBe(false);             // they've shared one already

    expect(await decideReview(admin, other.id, p.id, true)).toBe(false);                // not an admin
    expect(await decideReview(admin, boss.id, p.id, true)).toBe(true);
    expect(await decideReview(admin, boss.id, p.id, false)).toBe(false);                // nothing is waiting any more
    expect((await loadReviews(admin, p.id)).mine?.status).toBe("approved");

    await submitReview(admin, p.id, "Changed my mind about the wording.", "Feedback T.");
    expect((await loadReviews(admin, p.id)).mine).toMatchObject({ status: "pending", words: "Changed my mind about the wording." });   // a change waits again
    expect((await admin.from("testimonials").delete().eq("user_id", p.id)).error).toBeNull();
    expect((await loadReviews(admin, p.id)).mine).toBeNull();
  });

  it("can't be read or written with a person's own sign-in", { timeout: 60_000 }, async () => {
    const p = await person(20);
    await recordFeedback(admin, p.id, "fine");
    const link = await admin.auth.admin.generateLink({ type: "magiclink", email: p.email });
    const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
    expect((await client.auth.verifyOtp({ type: "email", token_hash: link.data.properties!.hashed_token })).error).toBeNull();
    expect((await client.from("feedback").select("id")).data ?? []).toEqual([]);
    expect((await client.from("feedback").insert({ user_id: p.id, rating: "good" })).error).not.toBeNull();
    expect((await client.from("testimonials").insert({ user_id: p.id, words: "x", name: "x", status: "approved" })).error).not.toBeNull();
  });
});
