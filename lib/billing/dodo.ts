// Dodo Payments, the seller of record (docs/DEPLOY_PLAN.md §3.4a). The only file that talks to Dodo: plain fetch,
// every answer checked with Zod, and the webhook signature check. Server code and tools only: the keys never reach
// the browser. API shapes: Dodo's OpenAPI 1.122.7, read 2026-11-16.
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { PLANS, type Plan } from "./plans";

export type DodoMode = "test" | "live";

/**
 * Which Dodo account, from BILLING_MODE. off: no billing, everyone has access (self-hosters). test: Dodo's test
 * account. pilot and live: Dodo's live account. Only `live` is open to everyone (billingOpen): test and pilot show
 * Settings → Plan to admins and BILLING_TESTERS and hold nobody back. pilot is the first half of going live: real
 * money, one payer.
 */
export function billingMode(): "off" | DodoMode {
  const m = process.env.BILLING_MODE;
  return m === "test" ? "test" : m === "live" || m === "pilot" ? "live" : "off";
}

/** Billing is open to everyone: Plan for all, read & export mode applies, the access line and the plan emails are on. */
export const billingOpen = () => process.env.BILLING_MODE === "live";

const HOSTS: Record<DodoMode, string> = { test: "https://test.dodopayments.com", live: "https://live.dodopayments.com" };

/** A Dodo setting for a mode: DODO_<NAME> in test, DODO_LIVE_<NAME> in live (API_KEY, WEBHOOK_SECRET, PRODUCT_MONTHLY, PRODUCT_YEARLY). */
export const dodoEnvName = (name: string, mode: DodoMode) => `DODO_${mode === "live" ? "LIVE_" : ""}${name}`;
export function dodoEnv(name: string, mode: DodoMode): string {
  const v = process.env[dodoEnvName(name, mode)];
  if (!v) throw new Error(`${dodoEnvName(name, mode)} must be set`);
  return v;
}

export { PLANS, type Plan } from "./plans";

export const WEBHOOK_PATH = "/api/billing/dodo";
// Everything that can change someone's access: each one is stored once, then the subscription is re-read from Dodo.
export const WEBHOOK_EVENTS = [
  "subscription.active", "subscription.renewed", "subscription.on_hold", "subscription.past_due", "subscription.paused",
  "subscription.unpaused", "subscription.cancelled", "subscription.failed", "subscription.expired",
  "subscription.plan_changed", "subscription.updated", "subscription.update_payment_method",
  "payment.succeeded", "payment.failed", "payment.processing", "payment.cancelled",
  "refund.succeeded", "refund.failed",
  "dispute.opened", "dispute.expired", "dispute.accepted", "dispute.cancelled", "dispute.challenged", "dispute.won", "dispute.lost",
] as const;

export class DodoError extends Error {
  constructor(readonly status: number, readonly code: string | undefined, message: string) {
    super(message);
  }
}

const Failure = z.object({ code: z.string().optional(), message: z.string().optional() });

/** One call to Dodo. Throws DodoError on a refusal, and a ZodError if the answer isn't shaped as expected. */
export async function dodo<T>(mode: DodoMode, method: "GET" | "POST" | "PATCH" | "DELETE", path: string, schema: z.ZodType<T>, body?: unknown): Promise<T> {
  const res = await fetch(HOSTS[mode] + path, {
    method,
    headers: { Authorization: `Bearer ${dodoEnv("API_KEY", mode)}`, ...(body !== undefined && { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON: reported below */ }
  if (!res.ok) {
    const f = Failure.safeParse(json);
    throw new DodoError(res.status, f.data?.code, `Dodo ${method} ${path}: ${res.status} ${f.data?.message ?? text.slice(0, 200)}`);
  }
  return schema.parse(json);
}

const Interval = z.enum(["Day", "Week", "Month", "Year"]);
const Metadata = z.record(z.string(), z.unknown());

export const Product = z.object({
  product_id: z.string(),
  name: z.string().nullish(),
  is_recurring: z.boolean(),
  tax_category: z.string(),
  pricing_mode: z.string().nullish(),
  metadata: Metadata,
  price: z.object({
    type: z.string(),
    currency: z.string(),
    price: z.number().int(),
    tax_inclusive: z.boolean().nullish(),
    payment_frequency_count: z.number().int().optional(),
    payment_frequency_interval: Interval.optional(),
    subscription_period_count: z.number().int().optional(),
    subscription_period_interval: Interval.optional(),
  }),
});
export type Product = z.infer<typeof Product>;
export const ProductList = z.object({ items: z.array(z.object({ product_id: z.string(), name: z.string().nullish(), metadata: Metadata })) });

export const LocalizedPrice = z.object({ id: z.string(), currency: z.string(), amount: z.number().int(), country_code: z.string().nullish() });
export const LocalizedPriceList = z.object({ items: z.array(LocalizedPrice) });

export const Webhook = z.object({ id: z.string(), url: z.string(), disabled: z.boolean().nullish(), filter_types: z.array(z.string()).nullish() });
export const WebhookList = z.object({ data: z.array(Webhook), done: z.boolean() });
export const WebhookSecret = z.object({ secret: z.string() });

const When = z.string().refine((s) => !Number.isNaN(Date.parse(s)), "not a date");

// Only the fields Saxi reads. `status` stays a string: a status Dodo adds later must not make a webhook fail.
export const Subscription = z.object({
  subscription_id: z.string(),
  status: z.string(),
  product_id: z.string(),
  currency: z.string(),
  recurring_pre_tax_amount: z.number().int(),
  payment_frequency_interval: Interval,
  next_billing_date: When,
  previous_billing_date: When,
  created_at: When,
  cancel_at_next_billing_date: z.boolean(),
  trial_period_days: z.number().int(),
  customer: z.object({ customer_id: z.string(), email: z.string() }),
  billing: z.object({ country: z.string() }),
  metadata: Metadata,
});
export type Subscription = z.infer<typeof Subscription>;

export const Customer = z.object({ customer_id: z.string(), email: z.string() });
export const Checkout = z.object({ session_id: z.string(), checkout_url: z.string().nullish() });
export const PortalSession = z.object({ link: z.string() });
export const Payment = z.object({
  payment_id: z.string(),
  subscription_id: z.string().nullish(),
  status: z.string().nullish(),
  total_amount: z.number().int(),
  currency: z.string(),
  created_at: When,
  customer: z.object({ customer_id: z.string(), email: z.string() }),
  refunds: z.array(z.object({ status: z.string().nullish() })).nullish(),
});

export const PaymentList = z.object({ items: z.array(z.object({ payment_id: z.string(), status: z.string().nullish(), total_amount: z.number().int(), currency: z.string(), created_at: When })) });
export const SubscriptionList = z.object({ items: z.array(z.object({ subscription_id: z.string(), status: z.string() })) });
export const Refund = z.object({ refund_id: z.string(), status: z.string().nullish() });

// A webhook delivery: Dodo's envelope around the object the event is about.
export const WebhookEvent = z.object({ business_id: z.string(), type: z.string(), timestamp: z.string(), data: z.record(z.string(), z.unknown()) });

/**
 * Is this delivery about something else the same Dodo business sells? Dodo sends every brand's events to every webhook.
 * Saxi is the business's main brand, whose id is the business's own. An event without a brand (a dispute has none)
 * is kept: it is matched on the customer further on.
 */
export const anotherBrand = (e: z.infer<typeof WebhookEvent>) => typeof e.data.brand_id === "string" && e.data.brand_id !== e.business_id;

/** What Dodo should hold for a plan: a tax-inclusive USD price that renews until cancelled, with country prices on. */
export function productBody(plan: Plan) {
  const p = PLANS[plan];
  return {
    name: p.name,
    description: "Saxi: the debrief, notes and time, read by Saxi's AI.",
    tax_category: "saas",
    pricing_mode: "by_country",
    metadata: { saxi_plan: plan },
    price: {
      type: "recurring_price",
      currency: "USD",
      price: p.usd,
      tax_inclusive: true,
      discount: 0,
      purchasing_power_parity: false,
      trial_period_days: 0,                      // the trial left is set on each checkout
      payment_frequency_count: 1,
      payment_frequency_interval: p.interval,
      subscription_period_count: 20,             // Dodo's "until cancelled": a period equal to the interval ends after one charge
      subscription_period_interval: "Year",
    },
  };
}

/**
 * Standard Webhooks: HMAC-SHA256 over `id.timestamp.rawBody` with the base64 secret after `whsec_`; the header holds
 * one or more `v1,<base64>` signatures; a timestamp more than 5 minutes off is refused (replays). `raw` must be the
 * body exactly as received.
 */
export function verifyWebhook(
  raw: string,
  h: { id?: string | null; timestamp?: string | null; signature?: string | null },
  secret: string,
  now = Date.now(),
): boolean {
  if (!h.id || !h.timestamp || !h.signature || !secret) return false;
  const t = Number(h.timestamp);
  if (!Number.isFinite(t) || Math.abs(now / 1000 - t) > 300) return false;
  const want = createHmac("sha256", Buffer.from(secret.replace(/^whsec_/, ""), "base64")).update(`${h.id}.${h.timestamp}.${raw}`).digest();
  return h.signature.split(" ").some((s) => {
    const [version, b64] = s.split(",");
    if (version !== "v1" || !b64) return false;
    const got = Buffer.from(b64, "base64");
    return got.length === want.length && timingSafeEqual(got, want);
  });
}
