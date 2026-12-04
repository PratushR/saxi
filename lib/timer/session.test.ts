import { describe, expect, it } from "vitest";
import { dayStrip, focusStep, gaps, projectSlots, secondsByProject, type Session } from "./session";

const ist = (s: string) => `${s}+05:30`;
const session = (o: Partial<Session>): Session => ({
  id: crypto.randomUUID(), started_at: ist("2026-10-10T10:00:00"), ended_at: ist("2026-10-10T11:00:00"),
  description: null, title: null, summary: null, project_id: null, project_suggestion: null,
  focus_level: null, effective_seconds: null, input_mode: "text", ai_status: "ok", item_id: null, auto: false, ...o,
});

describe("project colours", () => {
  const projects = ["a", "b", "c", "d", "e", "f", "g", "h"].map((name, i) => ({ id: name, name, status: "active", seconds: i * 10 }));
  const slots = projectSlots(projects);
  it("the most-tracked project gets the first hue", () => expect(slots.get("h")).toBe(1));
  it("only 7 hues: the least-tracked of 8 falls to grey (slot 8 would be red)", () => expect(slots.get("a")).toBe(0));
  it("ties go by name", () =>
    expect(projectSlots([{ id: "z", name: "Zed", status: "active", seconds: 0 }, { id: "y", name: "Abe", status: "active", seconds: 0 }]).get("y")).toBe(1));
});

describe("report math", () => {
  it("counts only the part of a session inside the range, and keys no-project as ''", () => {
    const late = session({ started_at: ist("2026-10-11T03:30:00"), ended_at: ist("2026-10-11T04:30:00"), project_id: "p" });
    expect(secondsByProject([late, session({})], ["2026-10-10"])).toEqual([["", 3600], ["p", 1800]]);
  });
});

describe("the Timer screen's day", () => {
  const at = (s: string) => Date.parse(ist(s));
  const s1 = session({ id: "a", started_at: ist("2026-10-12T09:05:00"), ended_at: ist("2026-10-12T10:20:00"), project_id: "p" });
  const s2 = session({ id: "b", started_at: ist("2026-10-12T10:40:00"), ended_at: ist("2026-10-12T12:10:00") });
  const run = session({ id: "r", started_at: ist("2026-10-12T15:20:00"), ended_at: null });

  it("places blocks in percent of 06:00 to midnight, the running one up to now", () => {
    const strip = dayStrip([s1, s2, run], "2026-10-12", at("2026-10-12T16:07:00"));
    const r = (n: number) => Math.round(n * 10) / 10;
    expect(strip.blocks.map((b) => [b.id, r(b.left), r(b.width), b.running])).toEqual([
      ["a", 17.1, 6.9, false], ["b", 25.9, 8.3, false], ["r", 51.9, 4.4, true],
    ]);
    expect(r(strip.now!)).toBe(56.2);
    expect(strip.ticks[0]).toEqual({ label: "6a", left: 0 });
  });
  it("gaps: between sessions and since the last one, newest first", () => {
    const g = gaps([s1, s2], at("2026-10-12T13:00:00"));
    expect(g.map((x) => [x.from.slice(11, 16), x.to.slice(11, 16)])).toEqual([["06:40", "07:30"], ["04:50", "05:10"]]);   // UTC
  });
  it("gaps: nothing since the last one while a timer runs; short gaps don't count", () => {
    expect(gaps([s1, run], at("2026-10-12T16:00:00")).length).toBe(1);
    expect(gaps([s1, s2], at("2026-10-12T12:20:00"), 15).length).toBe(1);
  });
  it("focus in 5 steps: stored 1-10 values map back to the nearest step", () =>
    expect([null, 1, 2, 3, 6, 7, 9, 10].map(focusStep)).toEqual([null, 1, 1, 2, 3, 4, 5, 5]));
});
