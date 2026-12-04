import { describe, expect, it } from "vitest";
import { mergesToReview } from "./merges";

// Kolkata (the default zone in tests). 2026-11-18 is a Wednesday. A night run at 03:00 belongs to the day before.
const at = (iso: string, answer: "keep" | "undo" | null = null) => ({ merged_at: iso, answer });
const sat = at("2026-11-14T10:00:00+05:30");          // Saturday 14 Nov
const tueNight = at("2026-11-18T03:00:00+05:30");     // the run at 03:00 Wednesday: Tuesday's day
const wedNight = at("2026-11-19T03:00:00+05:30");     // the run at 03:00 Thursday: Wednesday's day
const lastWeek = at("2026-11-10T22:00:00+05:30");     // Tuesday of the week before

describe("the week's merges, Wednesday to Friday", () => {
  const all = [sat, tueNight, wedNight, lastWeek];
  it("shows the seven days before Wednesday, on Wednesday, Thursday and Friday", () => {
    for (const day of ["2026-11-18", "2026-11-19", "2026-11-20"]) expect(mergesToReview(all, day)).toEqual([sat, tueNight]);
  });
  it("is gone on Saturday, and shows nothing Sunday to Tuesday", () => {
    for (const day of ["2026-11-21", "2026-11-22", "2026-11-16", "2026-11-17"]) expect(mergesToReview(all, day)).toEqual([]);
  });
  it("a merge made during the review days waits for next week's card", () => {
    expect(mergesToReview(all, "2026-11-25")).toEqual([wedNight]);
  });
  it("leaves out what's answered", () => {
    expect(mergesToReview([at("2026-11-14T10:00:00+05:30", "keep"), at("2026-11-15T10:00:00+05:30", "undo"), sat], "2026-11-18")).toEqual([sat]);
  });
});
