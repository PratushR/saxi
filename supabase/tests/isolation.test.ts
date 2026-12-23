// Two strangers on the live project (L2, DEPLOY_PLAN §3.1): each sees only their own rows in every table and view the
// API exposes (the owner's real data is the "other user"), can't write the server-only tables or anyone else's rows,
// and gets their sign-up rows, their time zone (SQL and login token) and a clean delete. The table list comes from the
// API itself, so a new table is checked without editing this file. Skipped without .env keys.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";
import { asUser, currentUser, withUser } from "@/lib/request-user";
import { addDays, localDay, setZoneSource } from "@/lib/time";
import { AccessEndedError, AiPausedError, spend } from "@/lib/usage";

try { process.loadEnvFile(".env"); } catch { /* no .env: suite is skipped */ }
const hasDb = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
const URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

type Person = { id: string; email: string; client: SupabaseClient; token: string };

describe.skipIf(!hasDb)("two users", () => {
  const admin = hasDb ? createAdminClient() : (null as never);
  const people: Person[] = [];
  let tables: string[] = [];
  let ownerId = "";

  const person = async (tz: string, name: string): Promise<Person> => {
    const email = `zz-iso-${crypto.randomUUID().slice(0, 8)}@example.com`;
    const made = await admin.auth.admin.createUser({ email, email_confirm: true, user_metadata: { timezone: tz, full_name: name } });
    if (made.error) throw made.error;
    const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
    if (link.error) throw link.error;
    const client = createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
    const v = await client.auth.verifyOtp({ type: "email", token_hash: link.data.properties.hashed_token });
    if (v.error) throw v.error;
    const p = { id: made.data.user.id, email, client, token: v.data.session!.access_token };
    people.push(p);
    return p;
  };

  let ny: Person, london: Person;

  beforeAll(async () => {
    ownerId = await getOwnerId(admin);
    // Both headers: a local Supabase reads the role from Authorization alone and would list a signed-out visitor's tables.
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY!;
    const spec = await fetch(`${URL}/rest/v1/`, { headers: { apikey: key, Authorization: `Bearer ${key}` } }).then((r) => r.json());
    tables = Object.keys(spec.definitions ?? {});
    [ny, london] = await Promise.all([person("America/New_York", "Alex Test"), person("Europe/London", "Sam Test")]);
  });

  afterAll(async () => {
    for (const p of people) await admin.auth.admin.deleteUser(p.id);
  });

  it("finds the tables to check", () => {
    expect(tables.length).toBeGreaterThan(20);
    expect(tables).toEqual(expect.arrayContaining(["notes", "settings", "accounts", "profiles", "usage_counters"]));
  });

  it("each user reads only their own rows, in every table and view", async () => {
    const seen = await Promise.all([ny, london].flatMap((p) => tables.map(async (t) => {
      const { data, error } = await p.client.from(t).select("*").limit(100);
      if (error) return { table: t, strangers: 0 };                       // no grant at all is also isolation
      return { table: t, strangers: (data ?? []).filter((r: Record<string, unknown>) => r.user_id !== p.id).length };
    })));
    expect(seen.filter((s) => s.strangers > 0)).toEqual([]);
  }, 60_000);

  it("a signed-out visitor reads nothing", async () => {
    const anon = createClient(URL, ANON, { auth: { persistSession: false } });
    const seen = await Promise.all(tables.map(async (t) => ({ table: t, rows: ((await anon.from(t).select("*").limit(5)).data ?? []).length })));
    expect(seen.filter((s) => s.rows > 0)).toEqual([]);
  }, 60_000);

  it("sign-up made their settings, profile and a 14-day trial", async () => {
    const [s, prof, acct] = await Promise.all([
      ny.client.from("settings").select("timezone").single(),
      ny.client.from("profiles").select("display_name").single(),
      ny.client.from("accounts").select("trial_ends_at, referral_code").single(),
    ]);
    expect(s.data?.timezone).toBe("America/New_York");
    expect(prof.data?.display_name).toBe("Alex Test");
    const days = (new Date(acct.data!.trial_ends_at).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(13.9);
    expect(days).toBeLessThan(14.1);
    expect(acct.data?.referral_code).toMatch(/^[0-9a-f]{8}$/);
  });

  it("server-only tables refuse their writes", async () => {
    const c = ny.client;
    expect((await c.from("accounts").update({ trial_ends_at: "2099-01-01" }).eq("user_id", ny.id).select()).data ?? []).toHaveLength(0);
    expect((await c.from("accounts").insert({ user_id: ny.id })).error).not.toBeNull();
    expect((await c.from("user_roles").insert({ user_id: ny.id, role: "admin" })).error).not.toBeNull();
    expect((await c.from("usage_counters").insert({ key: "x", bucket: "y" })).error).not.toBeNull();
    expect((await c.rpc("take_quota", { p_key: "x", p_bucket: "y", p_amount: 1, p_cap: 9 })).error).not.toBeNull();
    const { data } = await admin.from("accounts").select("trial_ends_at").eq("user_id", ny.id).single();
    expect(new Date(data!.trial_ends_at).getFullYear()).toBeLessThan(2099);
  });

  it("consents: only the server writes them, and the login token carries the agreed version", async () => {
    const claimsOf = (t: string) => JSON.parse(Buffer.from(t.split(".")[1], "base64url").toString());
    expect(claimsOf(london.token).consent).toBeUndefined();
    expect((await london.client.from("consents").insert({ user_id: london.id, kind: "terms", granted: true, version: "x" })).error).not.toBeNull();
    const made = await admin.from("consents").insert([
      { user_id: london.id, kind: "terms", granted: true, version: "2000-01-01" },
      { user_id: london.id, kind: "ai", granted: true, version: "2000-01-01" },
    ]);
    expect(made.error).toBeNull();
    expect((await london.client.from("consents").update({ granted: false }).eq("user_id", london.id).select()).data ?? []).toHaveLength(0);
    expect((await ny.client.from("consents").select("id")).data).toEqual([]);
    const fresh = await london.client.auth.refreshSession();
    expect(claimsOf(fresh.data.session!.access_token).consent).toBe("2000-01-01");
    expect(claimsOf(fresh.data.session!.access_token).tz).toBe("Europe/London");
  });

  it("access: the token says until when and why; only the server writes it (W1)", { timeout: 30_000 }, async () => {
    const claimsOf = (t: string) => JSON.parse(Buffer.from(t.split(".")[1], "base64url").toString());
    const access = async (id: string) => (await admin.rpc("access_for", { p_user: id })).data as { until: number | null; state: string };
    const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
    const days = (until: number | null) => (until! * 1000 - Date.now()) / 86_400_000;

    const start = claimsOf(ny.token).access;                                   // a new account: its 14-day trial
    expect(start.state).toBe("trial");
    expect(days(start.until)).toBeGreaterThan(13.9);
    expect(days(start.until)).toBeLessThan(14.1);
    // An account without a trial clock (those made before launch, like the owner's on Saxi's own database): no end, no claim.
    const early = await person("UTC", "Early Test");
    expect((await admin.from("accounts").update({ trial_ends_at: null }).eq("user_id", early.id)).error).toBeNull();
    expect(await access(early.id)).toEqual({ until: null, state: "open" });

    const c = ny.client;                                                       // nothing here is theirs to write or ask
    expect((await c.rpc("access_for", { p_user: ny.id })).error).not.toBeNull();
    expect((await c.from("entitlements").insert({ user_id: ny.id, source: "comp", ends_at: inDays(999) })).error).not.toBeNull();
    expect((await c.from("billing_events").insert({ webhook_id: "zz", type: "x", payload: {} })).error).not.toBeNull();
    expect((await c.from("email_sends").insert({ user_id: ny.id, key: "zz" })).error).not.toBeNull();
    expect((await c.from("accounts").update({ dodo_customer_id: "zz" }).eq("user_id", ny.id).select()).data ?? []).toHaveLength(0);

    // Free time ending before the trial changes nothing; the latest end date wins, and its row says why.
    const add = async (row: Record<string, unknown>) => expect((await admin.from("entitlements").insert({ user_id: ny.id, ...row })).error).toBeNull();
    await add({ source: "comp", ends_at: inDays(7), note: "zz test" });
    expect((await access(ny.id)).state).toBe("trial");
    await add({ source: "comp", ends_at: inDays(30), note: "zz test" });
    expect((await access(ny.id)).state).toBe("comp");
    await add({ source: "dodo", subscription_id: `zz_${ny.id}`, plan: "monthly", status: "active", ends_at: inDays(40) });
    expect((await access(ny.id)).state).toBe("paid");
    await admin.from("entitlements").update({ status: "on_hold" }).eq("subscription_id", `zz_${ny.id}`);
    const held = await access(ny.id);
    expect(held.state).toBe("hold");
    expect(days(held.until)).toBeGreaterThan(39.9);
    expect((await admin.from("entitlements").insert({ user_id: ny.id, source: "dodo", ends_at: inDays(1) })).error).not.toBeNull();   // a subscription row needs its id

    expect((await ny.client.from("entitlements").select("source")).data).toHaveLength(3);          // they read their own
    expect((await london.client.from("entitlements").select("source")).data).toEqual([]);
    const fresh = await ny.client.auth.refreshSession();
    expect(claimsOf(fresh.data.session!.access_token).access).toEqual(held);
    expect(claimsOf(fresh.data.session!.access_token).tz).toBe("America/New_York");
  });

  it("AI work runs only while the person's latest AI consent is a yes", async () => {
    await expect(withUser({ id: ny.id }, () => spend("ai"))).rejects.toBeInstanceOf(AiPausedError);   // never agreed
    await expect(withUser({ id: london.id }, () => spend("ai"))).resolves.toBeUndefined();          // agreed above
    await admin.from("consents").insert({ user_id: london.id, kind: "ai", granted: false, version: "2000-01-01" });
    await expect(withUser({ id: london.id }, () => spend("ai"))).rejects.toBeInstanceOf(AiPausedError);
  });

  it("read & export mode: once billing is live, the AI waits when a trial or plan has ended, and comes back with access", { timeout: 30_000 }, async () => {
    const lapsed = await person("UTC", "Lapsed Test");
    await admin.from("consents").insert([
      { user_id: lapsed.id, kind: "terms", granted: true, version: "2000-01-01" },
      { user_id: lapsed.id, kind: "ai", granted: true, version: "2000-01-01" },
    ]);
    await admin.from("accounts").update({ trial_ends_at: new Date(Date.now() - 86_400_000).toISOString() }).eq("user_id", lapsed.id);
    const without = async () => ((await admin.rpc("users_without_access")).data ?? []) as string[];
    const was = process.env.BILLING_MODE;
    try {
      process.env.BILLING_MODE = "test";                                       // before go-live nobody is held back
      await expect(withUser({ id: lapsed.id }, () => spend("ai"))).resolves.toBeUndefined();
      process.env.BILLING_MODE = "pilot";                                      // Dodo live for one payer: still nobody held back
      await expect(withUser({ id: lapsed.id }, () => spend("ai"))).resolves.toBeUndefined();
      process.env.BILLING_MODE = "live";
      await expect(withUser({ id: lapsed.id }, () => spend("ai"))).rejects.toBeInstanceOf(AccessEndedError);
      await expect(withUser({ id: lapsed.id }, () => spend("ai"))).rejects.toBeInstanceOf(AiPausedError);   // so every caller treats it as a pause
      await expect(withUser({ id: london.id }, () => spend("ai"))).rejects.not.toBeInstanceOf(AccessEndedError);   // in trial: only their own consent stops it
      expect(await without()).toContain(lapsed.id);
      expect(await without()).not.toContain(ownerId);
      expect(await without()).not.toContain(ny.id);
      expect((await lapsed.client.rpc("users_without_access")).error).not.toBeNull();
      const free = await admin.from("entitlements").insert({ user_id: lapsed.id, source: "comp", ends_at: new Date(Date.now() + 7 * 86_400_000).toISOString(), note: "zz test" });
      expect(free.error).toBeNull();
      await expect(withUser({ id: lapsed.id }, () => spend("ai"))).resolves.toBeUndefined();
      expect(await without()).not.toContain(lapsed.id);
    } finally {
      if (was === undefined) delete process.env.BILLING_MODE; else process.env.BILLING_MODE = was;
    }
  });

  it("work with no login (the PC's uploads, a route's after()) runs as the user it's for: their consent and zone", async () => {
    await expect(spend("ai")).resolves.toBeUndefined();                                             // nobody: a tool, exempt
    await expect(asUser(ny.id, () => spend("ai"))).rejects.toBeInstanceOf(AiPausedError);           // never agreed
    expect(await asUser(ny.id, async () => currentUser()?.tz)).toBe("America/New_York");
    expect(await asUser(ny.id, async () => currentUser()?.owner)).toBe(false);
  });

  it("a profile's name is theirs to change, nothing else", async () => {
    const ok = await ny.client.from("profiles").update({ display_name: "Alex" }).eq("user_id", ny.id).select("display_name");
    expect(ok.data?.[0]?.display_name).toBe("Alex");
    expect((await ny.client.from("profiles").update({ user_id: london.id }).eq("user_id", ny.id)).error).not.toBeNull();
  });

  it("the order (settings.order_on) is off for a new account and theirs to switch on; only then a weekly goal finished late is done for that week", async () => {
    // Due Friday 29 January 2027, finished on a Mon, Thu, Sun, then Mon, Tue, Fri, Sun.
    const days = ["2027-01-25", "2027-01-28", "2027-01-31", "2027-02-01", "2027-02-02", "2027-02-05", "2027-02-07"];
    const next = async (p: Record<string, unknown>, today: string, done = today) => (await ny.client.rpc("next_due", {
      p_item: { user_id: ny.id, project_id: crypto.randomUUID(), kind: "goal", due_date: "2027-01-29", repeat: { every: 1, unit: "week" }, ...p }, p_today: today, p_done: done,
    })).data;
    const all = (p: Record<string, unknown> = {}) => Promise.all(days.map((d) => next(p, d)));
    const plain = ["2027-02-05", "2027-02-05", "2027-02-05", "2027-02-05", "2027-02-05", "2027-02-05", "2027-02-12"];

    expect((await ny.client.from("settings").select("order_on").single()).data?.order_on).toBe(false);
    expect(await all()).toEqual(plain);
    const on = await ny.client.from("settings").update({ order_on: true }).eq("user_id", ny.id).select("order_on").single();
    expect(on.data?.order_on).toBe(true);
    expect(await all()).toEqual(["2027-02-05", "2027-02-05", "2027-02-05", "2027-02-05", "2027-02-12", "2027-02-12", "2027-02-12"]);
    for (const other of [{ kind: "task" }, { project_id: null }, { user_id: london.id }]) expect(await all(other)).toEqual(plain);
    expect(await next({}, "2027-02-02", "2027-02-01")).toBe("2027-02-05");   // said on Monday, applied on Tuesday

    // Said a week ago and applied only today, it was that week's: this week's is still to come.
    const today = (await admin.rpc("user_today", { p_user: ny.id })).data as string, before = addDays(today, -7);
    const { data: list } = await admin.from("projects").insert({ user_id: ny.id, name: "zz order" }).select("id").single();
    const { data: order } = await admin.from("items").insert({
      user_id: ny.id, project_id: list!.id, title: "zz order", kind: "goal", due_date: before, repeat: { every: 1, unit: "week" }, source: "manual",
    }).select("id").single();
    const { data: entry } = await admin.from("entries").insert({
      user_id: ny.id, kind: "quick", source: "text", transcript: "test", status: "needs_review", entry_day: before,
    }).select("id").single();
    expect((await ny.client.rpc("apply_extraction", { p_entry_id: entry!.id, p_ops: [{ op: "complete_item", item_id: order!.id }] })).error).toBeNull();
    const { data: copies } = await admin.from("items").select("due_date").eq("project_id", list!.id).eq("status", "open");
    expect(copies).toEqual([{ due_date: today }]);
    expect((await createClient(URL, ANON, { auth: { persistSession: false } }).rpc("next_due", { p_item: {}, p_today: days[0], p_done: days[0] })).error).not.toBeNull();
  });

  it("can't change the owner's rows", async () => {
    // A new database's owner has no note yet: one is made for this test and removed after it.
    let { data: note } = await admin.from("notes").select("id, title").eq("user_id", ownerId).limit(1).maybeSingle();
    const made = note ? null : crypto.randomUUID();
    if (made) note = (await admin.from("notes").insert({ id: made, user_id: ownerId, title: "zz-iso the owner's note" }).select("id, title").single()).data;
    const { data: setting } = await admin.from("settings").select("timezone").eq("user_id", ownerId).single();
    expect((await ny.client.from("notes").update({ title: "hijacked" }).eq("id", note!.id).select()).data ?? []).toHaveLength(0);
    expect((await ny.client.from("settings").update({ timezone: "UTC" }).eq("user_id", ownerId).select()).data ?? []).toHaveLength(0);
    expect((await ny.client.from("notes").delete().eq("id", note!.id).select()).data ?? []).toHaveLength(0);
    const after = await admin.from("notes").select("title").eq("id", note!.id).single();
    expect(after.data?.title).toBe(note!.title);
    expect((await admin.from("settings").select("timezone").eq("user_id", ownerId).single()).data?.timezone).toBe(setting!.timezone);
    if (made) await admin.from("notes").delete().eq("id", made);
  });

  it("dates things in their own zone: SQL, a new task's event and the login token", { timeout: 30_000 }, async () => {
    for (const p of [ny, london]) {
      const tz = p === ny ? "America/New_York" : "Europe/London";
      setZoneSource(() => tz);
      const today = localDay();
      setZoneSource(() => undefined);
      expect((await p.client.rpc("user_today", { p_user: p.id })).data).toBe(today);
      const task = await p.client.rpc("create_task", { p: { title: "zz zone test" } });
      expect(task.error).toBeNull();
      const ev = await p.client.from("events").select("occurred_on").eq("item_id", task.data.id).single();
      expect(ev.data?.occurred_on).toBe(today);
      const claims = JSON.parse(Buffer.from(p.token.split(".")[1], "base64url").toString());
      expect(claims.tz).toBe(tz);
    }
  });

  it("deleting a user leaves no rows behind", async () => {
    const gone = await person("UTC", "Gone Test");
    await gone.client.rpc("create_task", { p: { title: "zz delete test" } });
    await admin.auth.admin.deleteUser(gone.id);
    people.splice(people.indexOf(gone), 1);
    const left = await Promise.all(tables.map(async (t) => {
      const { data, error } = await admin.from(t).select("user_id").eq("user_id", gone.id).limit(1);
      return { table: t, rows: error ? 0 : (data ?? []).length };          // an error: a table without user_id
    }));
    expect(left.filter((l) => l.rows > 0)).toEqual([]);
  }, 60_000);
});
