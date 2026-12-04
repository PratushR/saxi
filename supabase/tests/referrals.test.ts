// Referrals in days on the live project (W3, DEPLOY_PLAN §3.6), with throwaway people: a friend's code moves their
// trial to 21 days once; the guards (own code, a +tag of their own mailbox, the code of someone they invited, one
// referrer, 7 days); each reward lands once, as the trial's end or as free time; the ledger is server-only. No emails go out (RESEND_API_KEY is unset
// while it runs). Skipped without .env keys.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyCode, grantDays, referralCheck } from "@/lib/referrals";
import { withUser } from "@/lib/request-user";
import { createAdminClient } from "@/lib/supabase/admin";

try { process.loadEnvFile(".env"); } catch { /* no .env: suite is skipped */ }
const hasDb = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
const DAY = 86_400_000;

describe.skipIf(!hasDb)("referrals", () => {
  const admin = hasDb ? createAdminClient() : (null as never);
  const made: string[] = [];
  const resend = process.env.RESEND_API_KEY;
  const tag = crypto.randomUUID().slice(0, 8);

  /** A person who agreed `agreedDaysAgo` days ago, with their trial running from then (as /api/consent does). */
  const person = async (local: string, agreedDaysAgo = 0) => {
    const email = `${local}@example.com`;
    const u = await admin.auth.admin.createUser({ email, email_confirm: true, user_metadata: { timezone: "UTC", full_name: "Ref Test" } });
    if (u.error) throw u.error;
    const id = u.data.user.id;
    made.push(id);
    const at = new Date(Date.now() - agreedDaysAgo * DAY).toISOString();
    const c = await admin.from("consents").insert([{ user_id: id, kind: "terms", granted: true, version: "2000-01-01", created_at: at }]);
    if (c.error) throw c.error;
    const t = await admin.from("accounts").update({ trial_ends_at: new Date(Date.parse(at) + 14 * DAY).toISOString() }).eq("user_id", id);
    if (t.error) throw t.error;
    return { id, email, code: (await admin.from("accounts").select("referral_code").eq("user_id", id).single()).data!.referral_code as string };
  };
  const trialDays = async (id: string) => (Date.parse((await admin.from("accounts").select("trial_ends_at").eq("user_id", id).single()).data!.trial_ends_at) - Date.now()) / DAY;
  const credits = async (id: string) => ((await admin.from("credits").select("reason, days, landed, user_id").eq("friend_id", id).order("id")).data ?? []);

  beforeAll(() => { delete process.env.RESEND_API_KEY; });
  afterAll(async () => {
    if (resend !== undefined) process.env.RESEND_API_KEY = resend;
    for (const id of made) await admin.auth.admin.deleteUser(id);
  });

  it("a friend's code: 21 days once, and the guards", { timeout: 60_000 }, async () => {
    const r = await person(`zz-ref-${tag}-r`);
    const f = await person(`zz-ref-${tag}-f`);
    expect(await applyCode(admin, f.id, `https://saxi.me/r/${r.code.toUpperCase()}`)).toMatchObject({ ok: true });
    expect(await trialDays(f.id)).toBeGreaterThan(20.9);
    expect(await trialDays(f.id)).toBeLessThan(21.1);
    expect(await credits(f.id)).toEqual([{ reason: "invited", days: 7, landed: "trial", user_id: f.id }]);
    expect((await admin.from("accounts").select("referred_by").eq("user_id", f.id).single()).data?.referred_by).toBe(r.id);

    expect(await applyCode(admin, f.id, r.code)).toMatchObject({ ok: false });                  // one referrer
    expect(await trialDays(f.id)).toBeLessThan(21.1);
    expect(await applyCode(admin, r.id, r.code)).toMatchObject({ ok: false });                  // their own code
    expect(await applyCode(admin, r.id, f.code)).toMatchObject({ ok: false, error: expect.stringContaining("joined with your code") });   // not both ways
    expect((await admin.from("accounts").select("referred_by").eq("user_id", r.id).single()).data?.referred_by).toBeNull();
    const alias = await person(`zz-ref-${tag}-r+2`);                                            // their own mailbox
    expect(await applyCode(admin, alias.id, r.code)).toMatchObject({ ok: false, error: expect.stringContaining("own code") });
    const late = await person(`zz-ref-${tag}-late`, 8);                                         // past 7 days
    expect(await applyCode(admin, late.id, r.code)).toMatchObject({ ok: false, error: expect.stringContaining("7 days") });
    expect(await applyCode(admin, late.id, "ffffffff")).toMatchObject({ ok: false });           // a code nobody has
  });

  it("the referrer's rewards land once each, by the tick", { timeout: 60_000 }, async () => {
    const r = await person(`zz-ref-${tag}-r2`);
    const f = await person(`zz-ref-${tag}-f2`, 5);                                              // agreed 5 days ago
    expect(await applyCode(admin, f.id, r.code)).toMatchObject({ ok: true });
    const check = () => withUser({ id: f.id, tz: "UTC" }, () => referralCheck(admin, f.id));
    expect(await check()).toBeNull();                                                           // nothing recorded yet

    const note = await admin.from("notes").insert({ id: crypto.randomUUID(), user_id: f.id, title: "zz", body: "first capture" });
    expect(note.error).toBeNull();
    const before = await trialDays(r.id);
    expect(await check()).toEqual({ joined: 7 });
    expect(await trialDays(r.id) - before).toBeCloseTo(7, 1);
    expect(await check()).toBeNull();                                                           // once each

    const paid = await admin.from("entitlements").insert({ user_id: f.id, source: "dodo", subscription_id: `zz_ref_${f.id}`, plan: "monthly", status: "active",
      ends_at: new Date(Date.now() + 20 * DAY).toISOString(), first_paid_at: new Date(Date.now() - 15 * DAY).toISOString() });
    expect(paid.error).toBeNull();
    expect(await check()).toEqual({ paid: 30 });
    expect((await credits(f.id)).map((c) => `${c.reason}:${c.days}:${c.landed}`)).toEqual(["invited:7:trial", "joined:7:trial", "paid:30:trial"]);

    // The ledger is theirs to read, never to write.
    const link = await admin.auth.admin.generateLink({ type: "magiclink", email: r.email });
    const client: SupabaseClient = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
    await client.auth.verifyOtp({ type: "email", token_hash: link.data.properties!.hashed_token });
    expect((await client.from("credits").select("reason")).data).toHaveLength(2);
    expect((await client.from("credits").insert({ user_id: r.id, reason: "paid", days: 30 })).error).not.toBeNull();
    expect((await client.rpc("add_trial_days", { p_user: r.id, p_days: 30 })).error).not.toBeNull();
  });

  it("after a trial has ended, days land as free time from now", { timeout: 30_000 }, async () => {
    const p = await person(`zz-ref-${tag}-lapsed`, 20);                                         // trial ended 6 days ago
    const got = await grantDays(admin, p.id, 7, "zz test");
    expect(got.landed).toBe("comp");
    expect((got.until!.getTime() - Date.now()) / DAY).toBeCloseTo(7, 1);
    const access = (await admin.rpc("access_for", { p_user: p.id })).data as { state: string };
    expect(access.state).toBe("comp");
  });
});
