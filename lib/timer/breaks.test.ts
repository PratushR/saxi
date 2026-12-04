import { describe, expect, it } from "vitest";
import { bellAt, boxPhase } from "./breaks";

describe("break bell", () => {
  const start = "2026-10-31T10:00:00.000Z";
  it("rings after the set minutes, later when snoozed, never when turned off for the session", () => {
    expect(bellAt(start, 50, null)).toBe(Date.parse("2026-10-31T10:50:00.000Z"));
    expect(bellAt(start, 50, { until: Date.parse("2026-10-31T11:05:00.000Z") })).toBe(Date.parse("2026-10-31T11:05:00.000Z"));
    expect(bellAt(start, 50, "off")).toBeNull();
  });
  it("walks the box: in, hold, out, rest, every 4 seconds", () => {
    expect([0, 4_000, 8_500, 12_000, 16_000].map(boxPhase)).toEqual(["Breathe in", "Hold", "Breathe out", "Rest", "Breathe in"]);
  });
});
