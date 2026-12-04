import { describe, expect, it } from "vitest";
import { billingMode, billingOpen, dodoEnvName, PLANS, productBody, verifyWebhook } from "./dodo";

// The example published with the Standard Webhooks spec (and Svix's "verify manually" page); the signature was
// recomputed with Python's hmac on 2026-11-16, so this isn't our own code checking itself.
const secret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";   // gitleaks:allow (the spec's own example, not a key of ours)
const raw = '{"test": 2432232314}';
const h = { id: "msg_p5jXN8AQM9LWM0D4loKWxJek", timestamp: "1614265330", signature: "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=" };
const then = 1614265330_000;

describe("verifyWebhook", () => {
  it("accepts the published example", () => {
    expect(verifyWebhook(raw, h, secret, then)).toBe(true);
    expect(verifyWebhook(raw, h, secret, then + 299_000)).toBe(true);
  });

  it("accepts when any of several signatures matches (a rotated secret)", () => {
    expect(verifyWebhook(raw, { ...h, signature: `v1,AAAA v2,zzzz ${h.signature}` }, secret, then)).toBe(true);
  });

  it("refuses a changed body, id, timestamp, secret or signature", () => {
    expect(verifyWebhook('{"test": 2432232315}', h, secret, then)).toBe(false);
    expect(verifyWebhook(raw, { ...h, id: "msg_other" }, secret, then)).toBe(false);
    expect(verifyWebhook(raw, { ...h, timestamp: "1614265331" }, secret, then)).toBe(false);
    expect(verifyWebhook(raw, h, "whsec_" + Buffer.from("another secret").toString("base64"), then)).toBe(false);
    expect(verifyWebhook(raw, { ...h, signature: "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLK1OE=" }, secret, then)).toBe(false);
    expect(verifyWebhook(raw, { ...h, signature: "g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=" }, secret, then)).toBe(false);
  });

  it("refuses an old or future delivery (a replay), and missing headers", () => {
    expect(verifyWebhook(raw, h, secret, then + 301_000)).toBe(false);
    expect(verifyWebhook(raw, h, secret, then - 301_000)).toBe(false);
    expect(verifyWebhook(raw, { ...h, timestamp: "soon" }, secret, then)).toBe(false);
    expect(verifyWebhook(raw, { ...h, signature: null }, secret, then)).toBe(false);
    expect(verifyWebhook(raw, { ...h, id: undefined }, secret, then)).toBe(false);
    expect(verifyWebhook(raw, h, "", then)).toBe(false);
  });
});

describe("plans and settings", () => {
  it("each plan renews until cancelled, tax included, at the launch prices", () => {
    expect(PLANS.monthly.usd).toBe(900);
    expect(PLANS.yearly.usd).toBe(7200);
    expect(PLANS.monthly.inr).toBe(29300);
    expect(PLANS.yearly.inr).toBe(299500);
    for (const plan of ["monthly", "yearly"] as const) {
      const { price, metadata } = productBody(plan);
      expect(metadata.saxi_plan).toBe(plan);
      expect(price.tax_inclusive).toBe(true);
      expect([price.subscription_period_count, price.subscription_period_interval]).toEqual([20, "Year"]);
      expect([price.payment_frequency_count, price.payment_frequency_interval]).toEqual([1, PLANS[plan].interval]);
    }
  });

  it("billing is off unless BILLING_MODE says test, pilot or live; only live is open to everyone; live settings have their own names", () => {
    const was = process.env.BILLING_MODE;
    try {
      delete process.env.BILLING_MODE;
      expect(billingMode()).toBe("off");
      process.env.BILLING_MODE = "on";
      expect(billingMode()).toBe("off");
      process.env.BILLING_MODE = "test";
      expect(billingMode()).toBe("test");
      expect(billingOpen()).toBe(false);
      process.env.BILLING_MODE = "pilot";                        // Dodo's live account, still closed to everyone but admins
      expect(billingMode()).toBe("live");
      expect(billingOpen()).toBe(false);
      process.env.BILLING_MODE = "live";
      expect(billingMode()).toBe("live");
      expect(billingOpen()).toBe(true);
    } finally {
      if (was === undefined) delete process.env.BILLING_MODE; else process.env.BILLING_MODE = was;
    }
    expect(dodoEnvName("API_KEY", "test")).toBe("DODO_API_KEY");
    expect(dodoEnvName("WEBHOOK_SECRET", "live")).toBe("DODO_LIVE_WEBHOOK_SECRET");
  });
});
