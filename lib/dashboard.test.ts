import { describe, expect, it } from "vitest";
import { essence, lastTouched, monthGrid, sync } from "./dashboard";
import { isoWeek } from "./time";

describe("lastTouched", () => {
  const ev = (occurred_on: string, type: string, project_id = "site") => ({ occurred_on, type, project_id });
  it("counts work on a project, not a task of it moved or dropped", () => {
    const worked = [ev("2026-10-05", "done"), ev("2026-10-08", "pushed"), ev("2026-10-09", "dropped")];
    expect(lastTouched(worked, []).get("site")).toBe("2026-10-05");
    expect(lastTouched([...worked, ev("2026-10-06", "progress")], []).get("site")).toBe("2026-10-06");
    expect(lastTouched([ev("2026-10-08", "pushed")], []).has("site")).toBe(false);
  });
  it("counts a new task, so a new project isn't untouched", () => {
    expect(lastTouched([ev("2026-10-07", "created", "new")], []).get("new")).toBe("2026-10-07");
  });
  it("counts tracked time, by the local day it began on", () => {
    const night = { started_at: "2026-10-07T20:00:00Z", project_id: "site" };   // 01:30 in Kolkata: still the 7th
    expect(lastTouched([ev("2026-10-05", "done")], [night]).get("site")).toBe("2026-10-07");
  });
});

describe("essence", () => {
  it("keeps the first sentence and drops the person's own name in front", () => {
    expect(essence("Pat spent the day on outreach. They also cooked.", "Pat")).toBe("Spent the day on outreach.");
    expect(essence("The user spent the day on outreach.", "Pat")).toBe("Spent the day on outreach.");
    expect(essence("Shipped v2 of the site.", "Pat")).toBe("Shipped v2 of the site.");
    expect(essence(null)).toBe("");
  });
  it("leaves another name, and a word that only starts like theirs, where it is", () => {
    expect(essence("Sam sent the contract.", "Pat")).toBe("Sam sent the contract.");
    expect(essence("Patterns from the week were reviewed.", "Pat")).toBe("Patterns from the week were reviewed.");
    expect(essence("Pat spent the day on outreach.")).toBe("Pat spent the day on outreach.");
  });
});

describe("monthGrid", () => {
  it("covers the month in Monday-first weeks, other months' days empty", () => {
    const grid = monthGrid("2026-10-15");
    expect(grid[0]).toEqual([null, null, null, "2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04"]);
    expect(grid.at(-1)).toEqual(["2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29", "2026-10-30", "2026-10-31", null]);
    expect(grid.flat().filter(Boolean)).toHaveLength(31);
  });
});

describe("sync (days with a debrief)", () => {
  // Week of Mon 26 Oct 2026; today Sat 31.
  const week = ["2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29", "2026-10-30", "2026-10-31", "2026-11-01"];
  it("counts the past days, not today before its debrief, nor the future", () => {
    expect(sync(week, new Set(["2026-10-26", "2026-10-27", "2026-10-29", "2026-10-30"]), "2026-10-31", [])).toEqual({ done: 4, of: 5, pct: 80 });
  });
  it("leaves out disconnect days unless he debriefed anyway", () => {
    expect(sync(week, new Set(["2026-10-26"]), "2026-10-27", [1])).toEqual({ done: 1, of: 1, pct: 100 });
    expect(sync(week, new Set(), "2026-10-27", [1])).toEqual({ done: 0, of: 0, pct: null });
  });
  it("doesn't count the days before his first capture", () => {
    expect(sync(week, new Set(["2026-10-29"]), "2026-10-31", [], "2026-10-29")).toEqual({ done: 1, of: 2, pct: 50 });
  });
});

describe("isoWeek", () => {
  it("numbers weeks as ISO does", () => {
    expect(isoWeek("2026-10-26")).toBe(44);
    expect(isoWeek("2026-11-01")).toBe(44);
    expect(isoWeek("2026-01-01")).toBe(1);
    expect(isoWeek("2027-01-01")).toBe(53);
  });
});
