import { beforeAll, describe, expect, it, vi } from "vitest";
import { compEmail, planCancelledEmail, renewalEmail, trialEndedEmail, trialEndingEmail, trialLastDayEmail, withdrawalEmail } from "@/lib/email";
import { refundIfWithdrawn } from "./apply";
import { byLaw, withdrawUntil, type PlanRow } from "./withdraw";

const now = new Date("2026-12-01T12:00:00.000Z");
const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
const row = (over: Partial<PlanRow> = {}): PlanRow => ({ plan: "monthly", status: "active", country: "IN", first_paid_at: ago(3), last_paid_at: ago(3), created_at: ago(17), ...over });

describe("withdrawUntil", () => {
  it("14 days from the first payment, for everyone", () => {
    expect(withdrawUntil(row(), false, now)).toBe(new Date(Date.parse(ago(3)) + 14 * 86_400_000).toISOString());
    expect(withdrawUntil(row({ first_paid_at: ago(13.9) }), false, now)).not.toBeNull();
    expect(withdrawUntil(row({ first_paid_at: ago(14.1) }), false, now)).toBeNull();
    expect(withdrawUntil(row({ country: "US", first_paid_at: ago(5) }), false, now)).not.toBeNull();
  });

  it("card taken during the trial, nothing charged yet: 14 days from the day they signed up for the plan", () => {
    expect(withdrawUntil(row({ first_paid_at: null, last_paid_at: null, created_at: ago(2) }), false, now)).not.toBeNull();
    expect(withdrawUntil(row({ first_paid_at: null, last_paid_at: null, created_at: ago(15) }), false, now)).toBeNull();
  });

  it("outside the EU, the EEA and the UK it's once per person; inside, every time", () => {
    expect(withdrawUntil(row({ country: "IN" }), true, now)).toBeNull();
    expect(withdrawUntil(row({ country: "US" }), true, now)).toBeNull();
    expect(withdrawUntil(row({ country: null }), true, now)).toBeNull();
    for (const country of ["DE", "FR", "NO", "GB"]) expect(withdrawUntil(row({ country }), true, now), country).not.toBeNull();
  });

  it("the UK also has 14 days after a yearly renewal; nobody else, and not on monthly", () => {
    const renewed = { plan: "yearly", first_paid_at: ago(370), last_paid_at: ago(5) };
    expect(withdrawUntil(row({ ...renewed, country: "GB" }), false, now)).toBe(new Date(Date.parse(ago(5)) + 14 * 86_400_000).toISOString());
    expect(withdrawUntil(row({ ...renewed, country: "DE" }), false, now)).toBeNull();
    expect(withdrawUntil(row({ ...renewed, country: "GB", plan: "monthly" }), false, now)).toBeNull();
    expect(withdrawUntil(row({ ...renewed, country: "GB", last_paid_at: ago(20) }), false, now)).toBeNull();
  });

  it("the button in the app is for plans billed in the EU, the EEA and the UK; everyone else writes to support", () => {
    for (const country of ["DE", "FR", "IE", "NO", "IS", "GB"]) expect(byLaw(country), country).toBe(true);
    for (const country of ["IN", "US", "GE", "PA", "CH", null, undefined, ""]) expect(byLaw(country), String(country)).toBe(false);
  });

  it("only while the plan is running", () => {
    for (const status of ["cancelled", "expired", "failed", "pending"]) expect(withdrawUntil(row({ status }), false, now), status).toBeNull();
    for (const status of ["active", "on_hold", "past_due"]) expect(withdrawUntil(row({ status }), false, now), status).not.toBeNull();
  });
});

describe("plan emails", () => {
  const all = [
    trialEndingEmail("Asha", "Saturday 28 November", true, true), trialEndingEmail("", "Saturday 28 November", false, false),
    trialLastDayEmail("Asha"), trialEndedEmail(""), planCancelledEmail("Asha", "Wednesday 16 December"), planCancelledEmail("", "Wednesday 16 December", false),
    withdrawalEmail("Asha", now, "INR 293.00", true), withdrawalEmail("Asha", now, "USD 9.00", false), withdrawalEmail("", now, null, false),
    withdrawalEmail("Asha", now, null, false, "INR 293.00"),
    renewalEmail("Asha", true, "Monday 16 November"), renewalEmail("", false, "Wednesday 16 December"), compEmail("Asha", 7, "Saturday 5 December", ""),
  ];

  it("never use the words the copy rules ban, and are signed", () => {
    for (const m of all) {
      expect(`${m.subject}\n${m.text}`, m.subject).not.toMatch(/overdue|failed|missed|streak/i);
      expect(m.text.trimEnd().endsWith("Pratush\nSaxi"), m.subject).toBe(true);
    }
  });

  it("the withdrawal email states the date and time it was received, and what happens to the money", () => {
    expect(withdrawalEmail("Asha", now, "INR 293.00", true).text).toContain("2026-12-01 at 12:00 UTC");
    expect(withdrawalEmail("Asha", now, "INR 293.00", true).text).toContain("refund of INR 293.00 is on its way");
    expect(withdrawalEmail("Asha", now, "INR 293.00", false).text).toContain("within 14 days");
    expect(withdrawalEmail("Asha", now, null, false).text).toContain("nothing to refund");
  });

  it("a payment still with the bank at that moment: no promise that nothing is charged, it is refunded if it goes through", () => {
    const text = withdrawalEmail("Asha", now, null, false, "INR 293.00").text;
    expect(text).toContain("A payment of INR 293.00 was already with your bank");
    expect(text).toContain("refunded in full within 14 days");
    expect(text).not.toContain("nothing will be charged");
    expect(text).not.toMatch(/\n{3}/);
  });

  it("a payment made before the withdrawal and one still with the bank: both are told", () => {
    const text = withdrawalEmail("Asha", now, "GBP 72.00", true, "GBP 72.00").text;
    expect(text).toContain("refund of GBP 72.00 is on its way");
    expect(text).toContain("already with your bank");
  });

  it("the cancellation email offers Keep my plan only when the cancel was scheduled", () => {
    expect(planCancelledEmail("Asha", "Wednesday 16 December").text).toContain("Keep my plan");
    const atOnce = planCancelledEmail("Asha", "Wednesday 16 December", false).text;
    expect(atOnce).not.toContain("Keep my plan");
    expect(atOnce).toContain("you keep everything until Wednesday 16 December");
  });

  it("the 3-days email points to Settings → Plan once billing is live, and asks for a reply before that", () => {
    expect(trialEndingEmail("Asha", "Saturday 28 November", true, true).text).toContain("https://app.saxi.me/settings#plan");
    expect(trialEndingEmail("Asha", "Saturday 28 November", true, true).text).toContain("₹293 a month");
    expect(trialEndingEmail("Asha", "Saturday 28 November", false, false).text).toContain("reply to this email");
  });
});

describe("refundIfWithdrawn", () => {
  // Dodo and Resend are both reached with fetch: answer by address, and note what was asked.
  const run = async (opts: { withdrew: boolean; refunds?: { status: string }[]; refuse?: boolean }) => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
      const what = `${init?.method ?? "GET"} ${String(url).replace(/^https:\/\/[^/]+/, "")}`;
      asked.push(String(url).includes("resend.com") ? `EMAIL ${(JSON.parse(init!.body!) as { subject: string }).subject}` : what);
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      if (String(url).includes("resend.com")) return json({ id: "em_1" });
      if (what === "GET /payments/pay_1") return json({ payment_id: "pay_1", subscription_id: "sub_1", status: "succeeded", total_amount: 29300, currency: "INR", created_at: "2026-11-30T12:00:00Z", customer: { customer_id: "cus_1", email: "a@example.com" }, refunds: opts.refunds ?? [] });
      if (what === "POST /refunds") return opts.refuse ? json({ code: "INSUFFICIENT_BALANCE", message: "balance too low" }, 409) : json({ refund_id: "ref_1", status: "pending" });
      return json({}, 404);
    });
    const db = { from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: opts.withdrew ? { sent_at: "2026-12-01T12:00:00.000Z" } : null, error: null }) }) }) }) }) };
    const note = await refundIfWithdrawn(db as never, "test", "user_1", "sub_1", "pay_1");
    vi.unstubAllGlobals();
    return { note, asked };
  };

  beforeAll(() => { process.env.DODO_API_KEY ??= "test_key"; process.env.RESEND_API_KEY ??= "re_test"; });

  it("no withdrawal on that plan: nothing is asked of Dodo", async () => {
    expect(await run({ withdrew: false })).toEqual({ note: null, asked: [] });
  });

  it("a payment that went through after the withdrawal is refunded, and Pratush is told", async () => {
    const { note, asked } = await run({ withdrew: true });
    expect(note).toBe("paid after a withdrawal: refunded");
    expect(asked).toEqual(["GET /payments/pay_1", "POST /refunds", "EMAIL [test] Dodo: refunded a payment made after a withdrawal: INR 293.00"]);
  });

  it("Dodo doesn't take the refund: flagged to send by hand", async () => {
    const { note, asked } = await run({ withdrew: true, refuse: true });
    expect(note).toBe("paid after a withdrawal: refund to send by hand");
    expect(asked.at(-1)).toBe("EMAIL [test] Dodo: refund to send by hand: INR 293.00");
  });

  it("the payment the withdrawal itself refunded (a delivery that came late): left alone", async () => {
    expect(await run({ withdrew: true, refunds: [{ status: "succeeded" }] })).toEqual({ note: null, asked: ["GET /payments/pay_1"] });
    expect((await run({ withdrew: true, refunds: [{ status: "failed" }] })).note).toBe("paid after a withdrawal: refunded");
  });
});
