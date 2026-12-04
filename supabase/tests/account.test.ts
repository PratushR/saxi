// Deleting an account on the live project (W4, lib/account.ts), with throwaway people only: the recordings in
// Storage, the rows kept by email and the usage counters go with the account; a plan that can't be cancelled at Dodo
// stops everything; an admin's account is refused. No emails go out (RESEND_API_KEY is unset while it runs) and Dodo
// is never called for real (its host is answered here). Skipped without .env keys.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { deleteAccount, emailCode, forgetPastTrials, OwnerAccount, startTrial, TRIAL_DAYS } from "@/lib/account";
import { createAdminClient } from "@/lib/supabase/admin";

try { process.loadEnvFile(".env"); } catch { /* no .env: suite is skipped */ }
const hasDb = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);

describe.skipIf(!hasDb)("deleting an account", () => {
  const admin = hasDb ? createAdminClient() : (null as never);
  const made: string[] = [];
  const codes: string[] = [];                                   // what deleting a throwaway person leaves in `past_trials`
  const env ={ RESEND_API_KEY: process.env.RESEND_API_KEY, BILLING_MODE: process.env.BILLING_MODE, DODO_API_KEY: process.env.DODO_API_KEY };
  const realFetch = globalThis.fetch;
  const dodoCalls: string[] = [];
  let dodoAnswer: (what: string) => Response = () => new Response("{}", { status: 500 });

  const person = async () => {
    const email = `zz-del-${crypto.randomUUID().slice(0, 8)}@example.com`;
    const u = await admin.auth.admin.createUser({ email, email_confirm: true, user_metadata: { timezone: "UTC", full_name: "Gone Test" } });
    if (u.error) throw u.error;
    made.push(u.data.user.id);
    codes.push(emailCode(email) ?? "");
    return { id: u.data.user.id, email };
  };
  const exists = async (id: string) => Boolean((await admin.auth.admin.getUserById(id)).data.user);

  beforeAll(() => {
    delete process.env.RESEND_API_KEY;
    process.env.BILLING_MODE = "test";
    process.env.DODO_API_KEY = "test_key";
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.includes("dodopayments.com")) return realFetch(input, init);
      const what = `${init?.method ?? "GET"} ${new URL(url).pathname}`;
      dodoCalls.push(what);
      return Promise.resolve(dodoAnswer(what));
    });
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    for (const id of made) await admin.auth.admin.deleteUser(id);
    await admin.from("past_trials").delete().in("email_code", codes.filter(Boolean));
  });

  it("takes the recordings, the rows kept by email and the counters with it", { timeout: 60_000 }, async () => {
    const p = await person();
    const up = await admin.storage.from("audio").upload(`${p.id}/zz-test.webm`, new Blob(["x"], { type: "audio/webm" }), { contentType: "audio/webm" });
    expect(up.error).toBeNull();
    expect((await admin.from("notes").insert({ id: crypto.randomUUID(), user_id: p.id, title: "zz delete test", body: "" })).error).toBeNull();
    expect((await admin.from("contact_messages").insert({ name: "Gone Test", email: p.email, message: "zz delete test" })).error).toBeNull();
    expect((await admin.from("usage_counters").insert({ key: `user:${p.id}:ai`, bucket: "2000-01-01", n: 1 })).error).toBeNull();

    expect(await deleteAccount(admin, p.id)).toEqual({ email: p.email, recordings: 1, plans: 0 });

    expect(await exists(p.id)).toBe(false);
    expect((await admin.storage.from("audio").list(p.id)).data).toEqual([]);
    expect((await admin.from("notes").select("id").eq("user_id", p.id)).data).toEqual([]);
    expect((await admin.from("contact_messages").select("id").eq("email", p.email)).data).toEqual([]);
    expect((await admin.from("usage_counters").select("key").like("key", `user:${p.id}:%`)).data).toEqual([]);
    expect(dodoCalls).toEqual([]);                              // no Dodo customer: Dodo isn't asked
  });

  it("cancels a running plan first, and deletes nothing when Dodo doesn't take it", { timeout: 60_000 }, async () => {
    const p = await person();
    expect((await admin.from("accounts").update({ dodo_customer_id: `cus_zz_${p.id.slice(0, 8)}` }).eq("user_id", p.id)).error).toBeNull();
    const list = () => Response.json({ items: [{ subscription_id: "sub_zz_1", status: "active" }, { subscription_id: "sub_zz_old", status: "cancelled" }] });

    dodoAnswer = (what) => (what.startsWith("GET") ? list() : new Response("{}", { status: 500 }));
    await expect(deleteAccount(admin, p.id)).rejects.toThrow(/Dodo PATCH/);
    expect(await exists(p.id)).toBe(true);

    dodoCalls.length = 0;
    dodoAnswer = (what) => (what.startsWith("GET") ? list() : Response.json({
      subscription_id: "sub_zz_1", status: "cancelled", product_id: "p", currency: "USD", recurring_pre_tax_amount: 900, payment_frequency_interval: "Month",
      next_billing_date: "2026-12-21T00:00:00Z", previous_billing_date: "2026-11-21T00:00:00Z", created_at: "2026-11-21T00:00:00Z",
      cancel_at_next_billing_date: false, trial_period_days: 0, customer: { customer_id: "c", email: p.email }, billing: { country: "US" }, metadata: {},
    }));
    expect(await deleteAccount(admin, p.id)).toMatchObject({ plans: 1 });
    expect(dodoCalls).toEqual(["GET /subscriptions", "PATCH /subscriptions/sub_zz_1"]);
    expect(await exists(p.id)).toBe(false);
  });

  it("the same address signing up again gets its old trial end back, not 14 new days", { timeout: 60_000 }, async () => {
    const p = await person();
    const ended = "2026-11-20T10:00:00+00:00";                  // a trial that ran out a while ago
    expect((await admin.from("accounts").update({ trial_ends_at: ended }).eq("user_id", p.id)).error).toBeNull();
    await deleteAccount(admin, p.id);
    const code = emailCode(p.email)!;
    codes.push(code);
    expect(code).toMatch(/^[0-9a-f]{64}$/);
    expect(emailCode(`  ${p.email.toUpperCase()} `)).toBe(code);                  // the same address however it is typed
    expect(emailCode(p.email.replace("@", "x@"))).not.toBe(code);
    expect((await admin.from("past_trials").select("email_code").eq("email_code", code)).data).toHaveLength(1);
    expect(JSON.stringify((await admin.from("past_trials").select("*").eq("email_code", code)).data)).not.toContain(p.email.split("@")[0]);

    const again = await admin.auth.admin.createUser({ email: p.email, email_confirm: true, user_metadata: { timezone: "UTC" } });
    expect(again.error).toBeNull();
    made.push(again.data.user!.id);
    expect(await startTrial(admin, again.data.user!.id, p.email)).toBe(true);
    const back = await admin.from("accounts").select("trial_ends_at").eq("user_id", again.data.user!.id).single();
    expect(Date.parse(back.data!.trial_ends_at)).toBe(Date.parse(ended));

    const fresh = await person();                                // someone new: 14 days from now
    expect(await startTrial(admin, fresh.id, fresh.email)).toBe(false);
    const got = await admin.from("accounts").select("trial_ends_at").eq("user_id", fresh.id).single();
    expect(Math.round((Date.parse(got.data!.trial_ends_at) - Date.now()) / 86_400_000)).toBe(TRIAL_DAYS);

    // 12 months on, the code is past its time: not used, and the daily cleanup removes it
    const later = new Date(Date.now() + 366 * 86_400_000);
    expect(await startTrial(admin, again.data.user!.id, p.email, later)).toBe(false);
    expect((await forgetPastTrials(admin, later).eq("email_code", code)).error).toBeNull();
    expect((await admin.from("past_trials").select("email_code").eq("email_code", code)).data).toEqual([]);
  });

  it("refuses an admin's account", { timeout: 60_000 }, async () => {
    const p = await person();                                   // a throwaway admin, never the real owner
    expect((await admin.from("user_roles").insert({ user_id: p.id, role: "admin" })).error).toBeNull();
    await expect(deleteAccount(admin, p.id)).rejects.toBeInstanceOf(OwnerAccount);
    expect(await exists(p.id)).toBe(true);
  });
});
