import { describe, expect, it } from "vitest";
import { Status, type JWSRenewalInfoDecodedPayload, type JWSTransactionDecodedPayload } from "@apple/app-store-server-library";
import { entitlementFromApple, envOf, envOfRow, readTransaction, NotApple } from "./apple";
import { GRACE_MS } from "./apply";

const now = new Date("2026-12-05T10:00:00.000Z");
const BOUGHT = Date.parse("2026-12-01T10:00:00.000Z");
const EXPIRES = Date.parse("2027-01-01T10:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const tx = (over: Partial<JWSTransactionDecodedPayload> = {}): JWSTransactionDecodedPayload => ({
  originalTransactionId: "2000000111", transactionId: "2000000111", productId: "me.saxi.app.monthly", bundleId: "me.saxi.app",
  purchaseDate: BOUGHT, originalPurchaseDate: BOUGHT, expiresDate: EXPIRES, currency: "USD", price: 10990, storefront: "USA", ...over,
});
const renews: JWSRenewalInfoDecodedPayload = { autoRenewStatus: 1 };
const cancelled: JWSRenewalInfoDecodedPayload = { autoRenewStatus: 0 };

describe("entitlementFromApple", () => {
  it("active and renewing: the paid period plus 3 days of slack, in the words Dodo's rows use", () => {
    expect(entitlementFromApple(Status.ACTIVE, tx(), renews, null, now, "Production")).toEqual({
      source: "apple", subscription_id: "2000000111", plan: "monthly", status: "active", ends_at: iso(EXPIRES + GRACE_MS), renews_at: iso(EXPIRES),
      cancel_at_period_end: false, currency: "USD", amount: 1099, void_renews_at: null, country: null, note: null,
      first_paid_at: iso(BOUGHT), last_paid_at: iso(BOUGHT),
    });
    expect(entitlementFromApple(Status.ACTIVE, tx({ productId: "me.saxi.app.yearly", price: 84990 }), renews, null, now, "Production")).toMatchObject({ plan: "yearly", amount: 8499 });
  });

  it("cancelled but paid for: ends with the period, no slack", () => {
    expect(entitlementFromApple(Status.ACTIVE, tx(), cancelled, null, now, "Production")).toMatchObject({ status: "active", cancel_at_period_end: true, ends_at: iso(EXPIRES) });
  });

  it("a payment that didn't go through: Apple's grace days if it gives any, else 3 days from the due date, never later than before", () => {
    const grace = EXPIRES + 16 * 86_400_000;
    expect(entitlementFromApple(Status.BILLING_GRACE_PERIOD, tx(), { ...renews, gracePeriodExpiresDate: grace }, null, now, "Production")).toMatchObject({ status: "past_due", ends_at: iso(grace) });
    expect(entitlementFromApple(Status.BILLING_RETRY, tx(), renews, { ends_at: iso(EXPIRES + GRACE_MS) }, now, "Production")).toMatchObject({ status: "on_hold", ends_at: iso(EXPIRES + GRACE_MS) });
    // After Apple's own grace days ran out, the 3 days from the due date are long over: nothing is added.
    expect(entitlementFromApple(Status.BILLING_RETRY, tx(), renews, { ends_at: iso(grace) }, now, "Production")!.ends_at).toBe(iso(EXPIRES + GRACE_MS));
    expect(entitlementFromApple(Status.BILLING_RETRY, tx(), renews, { ends_at: iso(EXPIRES) }, now, "Production")!.ends_at).toBe(iso(EXPIRES));
  });

  it("expired: over at the period's end. Refunded: over at once, and the payment no longer counts", () => {
    const past = tx({ expiresDate: Date.parse("2026-12-04T10:00:00.000Z") });
    expect(entitlementFromApple(Status.EXPIRED, past, cancelled, { ends_at: iso(past.expiresDate! + GRACE_MS) }, now, "Production")).toMatchObject({ status: "expired", ends_at: iso(past.expiresDate!), void_renews_at: null });
    const refunded = entitlementFromApple(Status.REVOKED, tx({ revocationDate: Date.parse("2026-12-03T10:00:00.000Z") }), renews, { ends_at: iso(EXPIRES + GRACE_MS), first_paid_at: iso(BOUGHT) }, now, "Production")!;
    expect(refunded).toMatchObject({ status: "expired", ends_at: "2026-12-03T10:00:00.000Z", void_renews_at: iso(EXPIRES), first_paid_at: null });
    expect(Date.parse(refunded.ends_at)).toBeLessThan(now.getTime());
  });

  it("the first payment's date is kept across renewals", () => {
    const renewed = tx({ transactionId: "2000000222", purchaseDate: EXPIRES, expiresDate: EXPIRES + 31 * 86_400_000 });
    expect(entitlementFromApple(Status.ACTIVE, renewed, renews, { ends_at: iso(EXPIRES), first_paid_at: iso(BOUGHT) }, now, "Production")).toMatchObject({ first_paid_at: iso(BOUGHT), last_paid_at: iso(EXPIRES) });
  });

  it("the test store: marked, and never a payment (no friend's reward hangs on it)", () => {
    expect(entitlementFromApple(Status.ACTIVE, tx(), renews, null, now, "Sandbox")).toMatchObject({ note: "sandbox", first_paid_at: null, last_paid_at: null, status: "active" });
    expect(envOfRow("sandbox")).toBe("Sandbox");
    expect(envOfRow(null)).toBe("Production");
  });

  it("another product, or a state Apple adds later: nothing is written", () => {
    expect(entitlementFromApple(Status.ACTIVE, tx({ productId: "me.saxi.app.lifetime" }), renews, null, now, "Production")).toBeNull();
    expect(entitlementFromApple(9, tx(), renews, null, now, "Production")).toBeNull();
  });
});

describe("whose signature", () => {
  const body = (o: object) => `x.${Buffer.from(JSON.stringify(o)).toString("base64url")}.y`;
  it("the store is read from a transaction and from a notification", () => {
    expect(envOf(body({ environment: "Sandbox" }))).toBe("Sandbox");
    expect(envOf(body({ data: { environment: "Production" } }))).toBe("Production");
    expect(envOf(body({ environment: "Xcode" }))).toBeNull();   // a build run from Xcode signs its own: never taken
    expect(envOf("not a token")).toBeNull();
  });

  it("a transaction nobody at Apple signed is refused", async () => {
    await expect(readTransaction(body({ environment: "Sandbox", bundleId: "me.saxi.app", originalTransactionId: "1", productId: "me.saxi.app.monthly" }))).rejects.toBeInstanceOf(NotApple);
    await expect(readTransaction(body({ environment: "Xcode" }))).rejects.toBeInstanceOf(NotApple);
  });
});
