import { describe, expect, it } from "vitest";
import { swipeCommits, tabOf } from "@/lib/utils";

describe("a sideways swipe (archive a note, change a tab)", () => {
  it("counts past 30% of the width, left or right", () => {
    expect(swipeCommits(130, 600, 400)).toBe(true);
    expect(swipeCommits(-130, 600, 400)).toBe(true);
  });
  it("a slow, short drag springs back", () => expect(swipeCommits(60, 600, 400)).toBe(false));
  it("a quick flick counts", () => expect(swipeCommits(-60, 80, 400)).toBe(true));
  it("a twitch doesn't", () => expect(swipeCommits(20, 10, 400)).toBe(false));
});

describe("tabOf", () => {
  const tabs = ["/time", "/time/tasks", "/time/x"];
  it("picks the longest tab a path is under", () => {
    expect(tabOf("/time/x", tabs)).toBe("/time/x");
    expect(tabOf("/time", tabs)).toBe("/time");
    expect(tabOf("/timeline", tabs)).toBeUndefined();
  });
});
