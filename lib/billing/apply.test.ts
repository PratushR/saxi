import { describe, expect, it } from "vitest";
import { cancelKind, entitlementFrom, GRACE_MS } from "./apply";
import { accessLine, hasAccess, priceLabel, trialDaysLeft, type Access } from "./plans";
import type { Subscription } from "./dodo";

const now = new Date("2026-11-20T10:00:00.000Z");
const at = (iso: string, plusMs = 0) => new Date(Date.parse(iso) + plusMs).toISOString();
const NEXT = "2026-12-20T10:00:00.000Z";
const sub = (over: Partial<Subscription> = {}): Subscription => ({
  subscription_id: "sub_1",
  status: "active",
  product_id: "pdt_1",
  currency: "USD",
  recurring_pre_tax_amount: 900,
  payment_frequency_interval: "Month",
  next_billing_date: NEXT,
  previous_billing_date: "2026-11-20T10:00:00.000Z",
  created_at: "2026-11-20T10:00:00.000Z",
  cancel_at_next_billing_date: false,
  trial_period_days: 0,
  customer: { customer_id: "cus_1", email: "a@example.com" },
  billing: { country: "US" },
  metadata: {},
  ...over,
});

describe("entitlementFrom", () => {
  it("active: until the next billing date plus 3 days of grace; a scheduled cancel gets no grace", () => {
    const row = entitlementFrom(sub(), null, now)!;
    expect(row.ends_at).toBe(at(NEXT, GRACE_MS));
    expect(row).toMatchObject({ plan: "monthly", status: "active", renews_at: NEXT, cancel_at_period_end: false, currency: "USD", amount: 900, void_renews_at: null });
    expect(entitlementFrom(sub({ cancel_at_next_billing_date: true }), null, now)!.ends_at).toBe(NEXT);
    expect(entitlementFrom(sub({ payment_frequency_interval: "Year" }), null, now)!.plan).toBe("yearly");
  });

  it("paused, or a status Dodo adds later: the end date stays where it was", () => {
    const prev = { ends_at: at(NEXT, GRACE_MS), void_renews_at: null };
    for (const status of ["paused", "something_new"]) {
      expect(entitlementFrom(sub({ status }), prev, now)).toMatchObject({ status, ends_at: prev.ends_at });
    }
  });

  it("payment didn't go through, charged on the day (cards outside India): 3 days from the date it was due", () => {
    const due = "2026-11-20T09:00:00.000Z";                                    // an hour ago; Dodo's dates haven't moved
    const held = sub({ status: "on_hold", next_billing_date: due, previous_billing_date: "2026-10-20T09:00:00.000Z" });
    const prev = { ends_at: at(due, GRACE_MS), void_renews_at: null };
    expect(entitlementFrom(held, prev, now)!.ends_at).toBe(at(due, GRACE_MS));
    expect(entitlementFrom({ ...held, status: "past_due" }, null, now)!.ends_at).toBe(at(due, GRACE_MS));   // first seen like this
  });

  it("payment didn't go through after India's 48 hours: Dodo had already moved the dates a month on, access still ends 3 days from the unpaid date", () => {
    const due = "2026-11-18T10:00:00.000Z";                                    // the renewal started 2 days ago
    const renewing = sub({ next_billing_date: "2026-12-18T10:00:00.000Z", previous_billing_date: due });
    const optimistic = entitlementFrom(renewing, null, new Date(due))!;        // while the bank's 48 hours ran
    expect(optimistic.ends_at).toBe(at("2026-12-18T10:00:00.000Z", GRACE_MS));
    const held = entitlementFrom({ ...renewing, status: "on_hold" }, optimistic, now)!;
    expect(held.ends_at).toBe(at(due, GRACE_MS));                              // 21 Nov, not 21 Dec
    const monthLater = new Date("2026-12-19T10:00:00.000Z");                   // the daily check, still on hold
    expect(entitlementFrom({ ...renewing, status: "on_hold" }, held, monthLater)!.ends_at).toBe(at(due, GRACE_MS));
    const paid = entitlementFrom(renewing, held, now)!;                        // they fixed the card: active again
    expect(paid.ends_at).toBe(at("2026-12-18T10:00:00.000Z", GRACE_MS));
  });

  it("cancelled after a payment that didn't go through: the end already set, not Dodo's next period (W5)", () => {
    const unpaidEnd = at(now.toISOString(), GRACE_MS);
    const first = entitlementFrom(sub({ status: "cancelled" }), { ends_at: unpaidEnd, void_renews_at: null, status: "on_hold" }, now)!;
    expect(first.ends_at).toBe(unpaidEnd);
    expect(entitlementFrom(sub({ status: "cancelled" }), { ends_at: first.ends_at, void_renews_at: null, status: "cancelled" }, now)!.ends_at).toBe(unpaidEnd);
  });

  it("cancelled: to the end of the paid period; expired or never started: now, and the same on a second pass", () => {
    expect(entitlementFrom(sub({ status: "cancelled" }), { ends_at: at(NEXT, GRACE_MS), void_renews_at: null }, now)!.ends_at).toBe(NEXT);
    const ended = entitlementFrom(sub({ status: "expired" }), { ends_at: at(NEXT, GRACE_MS), void_renews_at: null }, now)!;
    expect(ended.ends_at).toBe(now.toISOString());
    const later = new Date(now.getTime() + 3_600_000);
    expect(entitlementFrom(sub({ status: "expired" }), ended, later)!.ends_at).toBe(now.toISOString());
    expect(entitlementFrom(sub({ status: "failed" }), null, now)!.ends_at).toBe(now.toISOString());
  });

  it("a checkout that was opened and never paid leaves no row", () => {
    expect(entitlementFrom(sub({ status: "pending" }), null, now)).toBeNull();
  });

  it("a refund or dispute ends access now, keeps it ended while Dodo still shows that period, and a later paid period brings it back", () => {
    const paid = entitlementFrom(sub(), null, now)!;
    const refunded = entitlementFrom(sub(), paid, now, true)!;
    expect(refunded).toMatchObject({ ends_at: now.toISOString(), void_renews_at: NEXT });
    const later = new Date(now.getTime() + 86_400_000);                       // the daily check, or a late webhook
    expect(entitlementFrom(sub(), refunded, later)).toMatchObject({ ends_at: now.toISOString(), void_renews_at: NEXT });
    expect(entitlementFrom(sub({ status: "cancelled" }), refunded, later)!.ends_at).toBe(now.toISOString());
    const renewed = entitlementFrom(sub({ next_billing_date: "2027-01-20T10:00:00.000Z" }), refunded, later)!;
    expect(renewed).toMatchObject({ ends_at: at("2027-01-20T10:00:00.000Z", GRACE_MS), void_renews_at: null });
  });

  it("the same subscription applied twice gives the same row", () => {
    for (const status of ["active", "on_hold", "past_due", "paused", "cancelled", "expired"]) {
      const first = entitlementFrom(sub({ status }), null, now)!;
      expect(entitlementFrom(sub({ status }), first, new Date(now.getTime() + 60_000))).toEqual(first);
    }
  });
});

describe("trialDaysLeft", () => {
  it("rounds up to whole days, never below 0, and 0 without a trial clock", () => {
    expect(trialDaysLeft("2026-11-28T10:00:00.000Z", now)).toBe(8);
    expect(trialDaysLeft("2026-11-28T10:00:01.000Z", now)).toBe(9);
    expect(trialDaysLeft("2026-11-20T11:00:00.000Z", now)).toBe(1);
    expect(trialDaysLeft("2026-11-19T10:00:00.000Z", now)).toBe(0);
    expect(trialDaysLeft(null, now)).toBe(0);
  });
});

describe("the app's one line", () => {
  const at = (state: Access["state"], days: number): Access => ({ state, until: Math.round(now.getTime() / 1000 + days * 86_400) });
  it("says nothing while there's time, to the owner, or to someone paying", () => {
    expect(accessLine(null, now)).toBeNull();
    expect(accessLine({ until: null, state: "open" }, now)).toBeNull();
    expect(accessLine(at("trial", 3.5), now)).toBeNull();
    expect(accessLine(at("paid", 2), now)).toBeNull();
  });
  it("counts a trial's and free time's last 3 days", () => {
    expect(accessLine(at("trial", 2.5), now)).toBe("Your trial ends in 3 days");
    expect(accessLine(at("trial", 1.2), now)).toBe("Your trial ends in 2 days");
    expect(accessLine(at("trial", 0.4), now)).toBe("Your trial ends today");
    expect(accessLine(at("comp", 2), now)).toBe("Your free time ends in 2 days");
  });
  it("says when a payment didn't go through, and when access has ended", () => {
    expect(accessLine(at("hold", 2), now)).toBe("Your payment didn't go through");
    expect(accessLine(at("hold", -5), now)).toBe("Your payment didn't go through");
    expect(accessLine(at("trial", -1), now)).toBe("Your trial has ended");
    expect(accessLine(at("paid", -1), now)).toBe("Your plan has ended");
    expect(accessLine(at("comp", -0.1), now)).toBe("Your free time has ended");
  });
  it("never uses the words the copy rules ban", () => {
    for (const s of ["trial", "comp", "paid", "hold"] as const) for (const d of [-1, 0.5, 2, 10]) {
      expect(accessLine(at(s, d), now) ?? "").not.toMatch(/overdue|failed|missed|streak/i);
    }
  });
  it("access and prices", () => {
    expect(hasAccess({ until: null, state: "open" }, now)).toBe(true);
    expect(hasAccess(at("trial", 1), now)).toBe(true);
    expect(hasAccess(at("paid", -1), now)).toBe(false);
    expect([priceLabel("monthly", true), priceLabel("yearly", true), priceLabel("monthly", false), priceLabel("yearly", false)]).toEqual(["₹293", "₹2,995", "$9", "$72"]);
  });
});

describe("cancelKind", () => {
  const was = { ends_at: at(NEXT, GRACE_MS), void_renews_at: null, cancel_at_period_end: false, status: "active" };
  const row = (over: object = {}) => ({ status: "active", cancel_at_period_end: false, void_renews_at: null, ends_at: NEXT, ...over });

  it("a cancel scheduled in the portal is told once; undoing it and the period's end say nothing more", () => {
    expect(cancelKind(row({ cancel_at_period_end: true }), was, now)).toBe("scheduled");
    expect(cancelKind(row({ cancel_at_period_end: true }), { ...was, cancel_at_period_end: true }, now)).toBeNull();
    expect(cancelKind(row(), { ...was, cancel_at_period_end: true }, now)).toBeNull();
    expect(cancelKind(row({ status: "cancelled" }), { ...was, cancel_at_period_end: true }, now)).toBeNull();
    expect(cancelKind(row(), was, now)).toBeNull();
  });

  it("Cancel Now is told too, while paid days are left; not an end that came with a refund, nor one seen before", () => {
    expect(cancelKind(row({ status: "cancelled" }), was, now)).toBe("now");
    expect(cancelKind(row({ status: "cancelled", void_renews_at: NEXT, ends_at: now.toISOString() }), was, now)).toBeNull();
    expect(cancelKind(row({ status: "cancelled", ends_at: now.toISOString() }), was, now)).toBeNull();
    expect(cancelKind(row({ status: "cancelled" }), { ...was, status: "cancelled" }, now)).toBeNull();
    expect(cancelKind(row({ status: "cancelled" }), null, now)).toBeNull();
  });
});
