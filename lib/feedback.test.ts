import { describe, expect, it } from "vitest";
import { shouldAsk, shouldAskReview } from "./feedback";

const now = new Date("2026-11-21T12:00:00Z");
const ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();

describe("how is Saxi going?", () => {
  it("asks people who use Saxi often, a day and a half apart", () => {
    expect(shouldAsk({ days: 10, activeDays: 3, lastAskedAt: null }, now)).toBe(true);
    expect(shouldAsk({ days: 10, activeDays: 2, lastAskedAt: null }, now)).toBe(false);        // not often
    expect(shouldAsk({ days: 2, activeDays: 3, lastAskedAt: null }, now)).toBe(false);         // too new
    expect(shouldAsk({ days: 10, activeDays: 7, lastAskedAt: ago(35) }, now)).toBe(false);
    expect(shouldAsk({ days: 10, activeDays: 7, lastAskedAt: ago(36) }, now)).toBe(true);
  });
  it("asks for a line on saxi.me after a Good, 14 days in, once a month, never twice", () => {
    const s = { rating: "good" as const, days: 14, hasReview: false, lastReviewAskAt: null };
    expect(shouldAskReview(s, now)).toBe(true);
    expect(shouldAskReview({ ...s, rating: "fine" }, now)).toBe(false);
    expect(shouldAskReview({ ...s, rating: null }, now)).toBe(false);
    expect(shouldAskReview({ ...s, days: 13 }, now)).toBe(false);
    expect(shouldAskReview({ ...s, hasReview: true }, now)).toBe(false);
    expect(shouldAskReview({ ...s, lastReviewAskAt: ago(29 * 24) }, now)).toBe(false);
    expect(shouldAskReview({ ...s, lastReviewAskAt: ago(30 * 24) }, now)).toBe(true);
  });
});
