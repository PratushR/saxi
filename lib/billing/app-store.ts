// A plan bought inside the iPhone app (docs/APPLE_PLAN.md A3, steps 7 and 9): the page's side. The app's native piece
// is "SaxiStore" (mobile/ios/App/App/CapacitorView.swift); the server's is lib/billing/apple.ts. Apple takes the
// payment; the page only hands Apple's signed transaction to the server, which decides who has a plan.
import { z } from "zod";
import { native } from "@/lib/native";
import { PLANS, type Plan } from "./plans";

const Products = z.object({ products: z.array(z.object({ id: z.string(), price: z.string().min(1).max(40) })) });
const Held = z.object({ transactions: z.array(z.string().min(1)) });
const Bought = z.object({ transaction: z.string().min(1).optional(), pending: z.boolean().optional() });
const Claimed = z.object({ plan: z.boolean(), other: z.boolean() });

const PLAN_NAMES = Object.keys(PLANS) as Plan[];

/** What each plan costs in this person's App Store, in Apple's own words ("$10.99", "₹349"). A plan Apple didn't return is left out. */
export async function storePrices(): Promise<Partial<Record<Plan, string>>> {
  const { products } = Products.parse(await native("SaxiStore", "products", { ids: PLAN_NAMES.map((p) => PLANS[p].apple) }));
  return Object.fromEntries(PLAN_NAMES.flatMap((p) => { const found = products.find((x) => x.id === PLANS[p].apple); return found ? [[p, found.price]] : []; }));
}

/** Hands signed transactions to the server. `plan`: this account has one now. `other`: the subscription is another Saxi account's. */
async function claim(transactions: string[]) {
  const res = await fetch("/api/billing/apple/claim", { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify({ transactions: transactions.slice(0, 5) }) });
  const json: unknown = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((json as { error?: string }).error ?? "That didn't go through.");
  return Claimed.parse(json);
}

export type Outcome = "plan" | "pending" | "other" | "none";

/**
 * Apple's purchase sheet for a plan, for the account `account` (its id; Apple signs it into the transaction).
 * `pending`: someone else has to approve the purchase first; the plan starts by itself once they do.
 * Throws what went wrong; closing the sheet throws with code CANCELLED (lib/native.ts → cancelled).
 */
export async function buy(plan: Plan, account: string): Promise<Outcome> {
  const got = Bought.parse(await native("SaxiStore", "purchase", { id: PLANS[plan].apple, account }));
  if (!got.transaction) return "pending";
  const done = await claim([got.transaction]);
  return done.plan ? "plan" : done.other ? "other" : "none";
}

/**
 * The subscriptions this iPhone's Apple account holds, handed to the server. `ask`: "Restore purchases" was tapped, so
 * the App Store is asked afresh first (iOS may ask for the Apple password); without it, only what the phone already knows.
 */
export async function restore(ask: boolean): Promise<Outcome> {
  const { transactions } = Held.parse(await native("SaxiStore", ask ? "restore" : "owned"));
  if (!transactions.length) return "none";
  const done = await claim(transactions);
  return done.plan ? "plan" : done.other ? "other" : "none";
}

/** Apple's own sheet for changing or cancelling the subscription. Resolves when it closes. */
export const manage = () => native("SaxiStore", "manage");
