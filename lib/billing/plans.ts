// The two plans and the words about them. No server imports: the Settings screen and the app's one line use this too.

// Prices in the smallest unit; tax is included. India pays the fixed ₹ price (Dodo applies it by billing country);
// everyone else pays dollars (his call, 2026-11-16). `apple`: the same plan's id in the iPhone app's store, where
// Apple sets each country's price and the app shows what Apple reports, never these.
export const PLANS = {
  monthly: { name: "Saxi Monthly", interval: "Month", usd: 900, inr: 29300, apple: "me.saxi.app.monthly" },
  yearly: { name: "Saxi Yearly", interval: "Year", usd: 7200, inr: 299500, apple: "me.saxi.app.yearly" },
} as const;
export type Plan = keyof typeof PLANS;

const DAY = 86_400_000;

/** "₹293" or "$9": what the plan costs each period where this person is billed. */
export function priceLabel(plan: Plan, inr: boolean): string {
  const minor = inr ? PLANS[plan].inr : PLANS[plan].usd;
  return `${inr ? "₹" : "$"}${(minor / 100).toLocaleString(inr ? "en-IN" : "en-US", { maximumFractionDigits: 2 })}`;
}

/** Whole days of trial left, rounded up: what the checkout gives as Dodo's trial, so the first charge lands when the trial ends. */
export function trialDaysLeft(trialEndsAt: string | null | undefined, now: Date): number {
  if (!trialEndsAt) return 0;
  return Math.max(0, Math.ceil((Date.parse(trialEndsAt) - now.getTime()) / DAY));
}

/** What `access_for` returns and the login token carries as "access": until when (epoch seconds; null = no end) and why. */
export type Access = { until: number | null; state: "open" | "trial" | "comp" | "paid" | "hold" };

export const hasAccess = (a: Access, now: Date) => a.until === null || a.until * 1000 > now.getTime();

/**
 * The app's one line about access, or null when there's nothing to say: a trial's (or free time's) last 3 days, a
 * payment that didn't go through, and after access has ended. It links to Settings → Plan.
 */
export function accessLine(a: Access | null | undefined, now: Date): string | null {
  if (!a || a.until === null) return null;
  const left = a.until * 1000 - now.getTime();
  if (a.state === "hold") return "Your payment didn't go through";
  const what = a.state === "trial" ? "trial" : a.state === "comp" ? "free time" : "plan";
  if (left <= 0) return `Your ${what} has ended`;
  if (a.state === "paid" || left > 3 * DAY) return null;
  const days = Math.ceil(left / DAY);
  return `Your ${what} ends ${days <= 1 ? "today" : `in ${days} days`}`;
}
