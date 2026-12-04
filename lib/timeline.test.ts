import { describe, expect, it } from "vitest";
import { anchor, levelDown, levelUp, monthEnd, period, periodKey, timelineHref } from "./timeline";

describe("timeline levels", () => {
  it("finds each level's period", () => {
    expect(period("week", "2026-10-31", "2026-10-10", "2026-10-31")).toEqual({ from: "2026-10-26", last: "2026-11-01" });
    expect(period("month", "2026-02-10", "2026-01-01", "2026-10-31")).toEqual({ from: "2026-02-01", last: "2026-02-28" });
    expect(period("year", "2026-10-31", "2026-10-10", "2026-10-31")).toEqual({ from: "2026-01-01", last: "2026-12-31" });
    expect(period("life", "2026-10-31", "2024-05-02", "2026-10-31")).toEqual({ from: "2024-01-01", last: "2026-12-31" });
    expect(monthEnd("2028-02-14")).toBe("2028-02-29");
  });

  it("keys digests by the period's first day", () => {
    expect(periodKey("week", "2026-10-31")).toBe("2026-10-26");
    expect(periodKey("month", "2026-10-31")).toBe("2026-10-01");
    expect(periodKey("year", "2026-10-31")).toBe("2026-01-01");
  });

  it("carries today, else the period's last day, to another level", () => {
    expect(anchor("2026-10-01", "2026-10-31", "2026-10-15")).toBe("2026-10-15");
    expect(anchor("2026-09-01", "2026-09-30", "2026-10-15")).toBe("2026-09-30");
  });

  it("builds addresses, week at today being the plain one", () => {
    const today = "2026-10-31";
    expect(timelineHref("week", today, today)).toBe("/timeline");
    expect(timelineHref("month", "2026-09-30", today)).toBe("/timeline?view=month&at=2026-09-30");
    expect(timelineHref("life", "2026-09-30", today)).toBe("/timeline?view=life");
    expect(timelineHref("day", "2026-10-20", today)).toBe("/timeline?day=2026-10-20");
  });

  it("steps up and down, stopping at day and life", () => {
    expect(levelUp("week")).toBe("month");
    expect(levelUp("life")).toBeNull();
    expect(levelDown("week")).toBe("day");
    expect(levelDown("day")).toBeNull();
  });
});
