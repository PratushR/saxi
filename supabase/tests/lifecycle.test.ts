// Tips by email on the live project (W4, lib/lifecycle.ts), with throwaway people: nothing without the switch or
// without "Tips and offers by email"; one feature a day, skipping what they use; the week for an unopened review; the
// day's cap; and the link that stops them. Resend is answered here, so no email leaves. Skipped without .env keys.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/email/unsubscribe/route";
import { lifecycleEmails, unsubscribeUrl } from "@/lib/lifecycle";
import { withUser } from "@/lib/request-user";
import { createAdminClient } from "@/lib/supabase/admin";
import { addDays, DAY_STARTS_AT_HOUR, dayOfWeek, zonedTime } from "@/lib/time";

try { process.loadEnvFile(".env"); } catch { /* no .env: suite is skipped */ }
const hasDb = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
const DAY = 86_400_000;

describe.skipIf(!hasDb)("tips by email", () => {
  const admin = hasDb ? createAdminClient() : (null as never);
  const made: string[] = [];
  const env = { RESEND_API_KEY: process.env.RESEND_API_KEY, LIFECYCLE_EMAILS: process.env.LIFECYCLE_EMAILS, LIFECYCLE_DAILY_CAP: process.env.LIFECYCLE_DAILY_CAP };
  const realFetch = globalThis.fetch;
  const mail: { to: string; subject: string; text: string; headers?: Record<string, string> }[] = [];
  // Their day as Saxi counts it (from 04:00): with the calendar date, a run between 00:00 and 04:00 UTC was a day off.
  const today = new Date(Date.now() - DAY_STARTS_AT_HOUR * 3_600_000).toISOString().slice(0, 10);
  const at1030 = (day: string) => zonedTime(day, 10, 30, "UTC");

  /** A person who agreed `days` before today, with tips on or off. */
  const person = async (days: number, tips = true) => {
    const email = `zz-life-${crypto.randomUUID().slice(0, 8)}@example.com`;
    const u = await admin.auth.admin.createUser({ email, email_confirm: true, user_metadata: { timezone: "UTC", full_name: "Life Test" } });
    if (u.error) throw u.error;
    const id = u.data.user.id;
    made.push(id);
    const when = new Date(at1030(today).getTime() - days * DAY).toISOString();
    const c = await admin.from("consents").insert([
      { user_id: id, kind: "terms", granted: true, version: "2000-01-01", created_at: when },
      { user_id: id, kind: "marketing", granted: tips, version: "2000-01-01", created_at: when },
    ]);
    if (c.error) throw c.error;
    return { id, email };
  };
  const run = (id: string, now: Date, dow = 3) => withUser({ id, tz: "UTC" }, () => lifecycleEmails(admin, { user_id: id, weekly_review_dow: dow }, now));

  beforeAll(() => {
    process.env.RESEND_API_KEY = "re_test";
    process.env.LIFECYCLE_EMAILS = "on";
    process.env.LIFECYCLE_DAILY_CAP = "100000";
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input instanceof Request ? input.url : input).includes("api.resend.com")) return realFetch(input, init);
      mail.push(JSON.parse(String(init?.body)));
      return Promise.resolve(Response.json({ id: "re_test_1" }));
    });
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    for (const id of made) await admin.auth.admin.deleteUser(id);
  });

  it("a feature a day in the first week, skipping what they use, until they stop it", { timeout: 90_000 }, async () => {
    const p = await person(1);
    const off = await person(1, false);
    const d = (n: number) => at1030(addDays(today, n));

    process.env.LIFECYCLE_EMAILS = "";
    expect(await run(p.id, d(0))).toBeNull();                                           // the switch is off
    process.env.LIFECYCLE_EMAILS = "on";
    expect(await run(off.id, d(0))).toBeNull();                                         // tips off
    expect(await run(p.id, zonedTime(today, 9, 45, "UTC"))).toBeNull();                 // before 10:00
    expect(await run(p.id, zonedTime(today, 12, 15, "UTC"))).toBeNull();                // past 12:00
    expect(mail).toEqual([]);

    expect(await run(p.id, d(0))).toEqual({ sent: "life:feature:debrief" });
    expect(mail).toHaveLength(1);
    expect(mail[0]).toMatchObject({ to: p.email, subject: "Start with one minute, out loud" });
    expect(mail[0].text).toMatch(/^Hi Life Test,\n\n/);
    expect(mail[0].text).toContain(`Stop these emails: ${unsubscribeUrl(p.id)}`);
    expect(mail[0].headers).toEqual({ "List-Unsubscribe": `<${unsubscribeUrl(p.id)}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
    expect(await run(p.id, new Date(d(0).getTime() + 15 * 60_000))).toBeNull();         // one a day

    expect(await run(p.id, d(1))).toEqual({ sent: "life:feature:reminders" });
    expect((await admin.from("notes").insert({ id: crypto.randomUUID(), user_id: p.id, title: "zz life test", body: "" })).error).toBeNull();
    expect((await admin.from("items").insert({ user_id: p.id, title: "zz life test", source: "manual" })).error).toBeNull();
    expect(await run(p.id, d(2))).toEqual({ sent: "life:feature:timer" });              // tasks: used, skipped
    expect(await run(p.id, d(3))).toEqual({ sent: "life:feature:watcher" });            // notes: used, skipped

    // The link in the emails: opening it only asks; the button (a POST) turns tips off; a made-up link is refused.
    const link = unsubscribeUrl(p.id);
    expect((await GET(new Request(link))).status).toBe(200);
    expect(await run(p.id, d(4))).toEqual({ sent: "life:feature:timeline" });
    expect((await POST(new Request(link.replace(/t=\w/, "t=z"), { method: "POST" }))).status).toBe(400);
    const stopped = await POST(new Request(link, { method: "POST", body: "List-Unsubscribe=One-Click" }));
    expect(stopped.status).toBe(200);
    expect(await stopped.text()).toContain("Done");
    const choice = await admin.from("consents").select("granted").eq("user_id", p.id).eq("kind", "marketing").order("created_at", { ascending: false }).limit(1).single();
    expect(choice.data?.granted).toBe(false);
    const before = mail.length;
    expect(await run(p.id, at1030(addDays(today, 30)))).toBeNull();                      // quiet for weeks, but they stopped the emails
    expect(mail).toHaveLength(before);
  });

  it("the week for an unopened review, the quiet note once, and the day's cap", { timeout: 90_000 }, async () => {
    const p = await person(20);
    const end = addDays(today, -1);
    const dow = dayOfWeek(end);                                 // their review day was yesterday
    const content = { version: 1, headline: "3 done · 2h tracked", counts: { done: 3, projects: 1, wins: 2, moved: 1, decisions: 0, ideas: 0, seconds: 7200, debrief_days: 2 }, picks: [{ id: "x", title: "zz life test", why: "due Mon 5 Jan" }] };
    expect((await admin.from("reviews").insert({ user_id: p.id, period: "week", period_start: addDays(end, -6), period_end: end, content })).error).toBeNull();
    expect((await admin.from("notes").insert({ id: crypto.randomUUID(), user_id: p.id, title: "zz life test", body: "" })).error).toBeNull();   // active today

    process.env.LIFECYCLE_DAILY_CAP = "-1";                     // nothing fits under it
    expect(await run(p.id, at1030(today), dow)).toEqual({ held: `life:week:${end}` });
    process.env.LIFECYCLE_DAILY_CAP = "100000";
    mail.length = 0;
    expect(await run(p.id, at1030(today), dow)).toEqual({ sent: `life:week:${end}` });
    expect(mail[0].subject).toBe("Your week: 3 done · 2h tracked");
    expect(mail[0].text).toContain("2 wins · 1 moved");
    expect(mail[0].text).toContain("ready, with 1 suggested pick for the week ahead:");
    expect(mail[0].text).toContain("https://app.saxi.me/review/week");

    expect(await run(p.id, at1030(addDays(today, 6)), dow)).toBeNull();                  // 6 quiet days: not yet
    expect(await run(p.id, at1030(addDays(today, 8)), dow)).toEqual({ sent: "life:quiet" });
    expect(mail.at(-1)?.subject).toBe("No backlog. Just the 3 biggest things.");
    expect(await run(p.id, at1030(addDays(today, 20)), dow)).toBeNull();                 // once
  });
});
