import { describe, expect, it } from "vitest";
import { dueNudges, type NudgeState } from "./nudges";

const ist = (s: string) => new Date(`${s}+05:30`);
const base = (now: string, more: Partial<NudgeState> = {}): NudgeState => ({
  now: ist(now),
  times: { morning: "08:30:00", evening: "21:30:00", review: { dow: 0, at: "18:00:00" } },
  sent: [], enteredToday: false, lastEntryDay: "2026-10-12",
  picks: 0, dueToday: 0, meetings: 0, promises: [], slipping: [], reviewReady: false,
  ...more,
});
const kinds = (s: NudgeState) => dueNudges(s).map((n) => n.kind);

describe("morning brief (Tue 13 Oct 2026, 08:30)", () => {
  it("says what the day holds, in BUILD_PLAN's words", () => {
    const [n] = dueNudges(base("2026-10-13T08:31:00", { picks: 3, promises: [{ title: "Send demo video", due: "2026-10-15" }] }));
    expect(n).toMatchObject({ kind: "morning", title: "Today: 3 picks, 1 promise due Thursday.", body: "", url: "/time/tasks" });
  });
  it("adds the slip line for a task moved 3 times", () => {
    const [n] = dueNudges(base("2026-10-13T08:45:00", { picks: 1, meetings: 2, slipping: [{ title: "Write launch post", times: 3 }] }));
    expect(n.title).toBe("Today: 1 pick, 2 meetings.");
    expect(n.body).toBe("“Write launch post” moved 3 times. Break it down or drop it?");
  });
  it("stays quiet when nothing is picked, due, promised or slipping", () => expect(kinds(base("2026-10-13T08:31:00"))).toEqual([]));
  it("waits for its time, and gives up 2 hours after it", () => {
    const busy = { picks: 2 };
    expect(kinds(base("2026-10-13T08:29:00", busy))).toEqual([]);
    expect(kinds(base("2026-10-13T10:29:00", busy))).toEqual(["morning"]);
    expect(kinds(base("2026-10-13T10:31:00", busy))).toEqual([]);
  });
  it("goes once a day, and not at all when switched off", () => {
    expect(kinds(base("2026-10-13T09:00:00", { picks: 2, sent: ["morning"] }))).toEqual([]);
    expect(kinds(base("2026-10-13T09:00:00", { picks: 2, times: { morning: null, evening: null, review: null } }))).toEqual([]);
  });
});

describe("evening (21:30)", () => {
  it("asks for 60 seconds on a day with no capture", () => {
    expect(dueNudges(base("2026-10-13T21:31:00"))[0]).toMatchObject({ kind: "evening", title: "60 seconds: what happened today?", url: "/capture" });
  });
  it("stays quiet once he has talked today", () => expect(kinds(base("2026-10-13T21:31:00", { enteredToday: true }))).toEqual([]));
  it("after 2 silent days asks for a catch-up instead, never the backlog", () => {
    expect(dueNudges(base("2026-10-13T21:31:00", { lastEntryDay: "2026-10-11" }))[0].title)
      .toBe("No backlog. Just the 3 biggest things since Sunday.");
    expect(dueNudges(base("2026-10-13T21:31:00", { lastEntryDay: "2026-09-30" }))[0].title)
      .toBe("No backlog. Just the 3 biggest things since last time.");
  });
  it("a time after midnight belongs to the night of the day before", () => {
    const late = base("2026-10-14T00:40:00", { times: { morning: null, evening: "00:30:00", review: null } });
    expect(kinds(late)).toEqual(["evening"]);                              // still Tuesday's local day
  });
});

describe("weekly review (Sunday 18:00)", () => {
  it("goes on Sunday evening once the review is built", () => {
    expect(dueNudges(base("2026-10-18T18:05:00", { reviewReady: true, enteredToday: true }))).toEqual([
      { kind: "review", title: "Your week in 60 seconds is ready.", body: "", url: "/review/week" },
    ]);
  });
  it("waits for the review and for its day", () => {
    expect(kinds(base("2026-10-18T18:05:00", { enteredToday: true }))).toEqual([]);
    expect(kinds(base("2026-10-17T18:05:00", { reviewReady: true, enteredToday: true }))).toEqual([]);
  });
});

describe("disconnect days (his Sunday detox)", () => {
  it("sends no evening nudge on a disconnect day", () => {
    expect(kinds(base("2026-10-18T21:31:00", { lastEntryDay: "2026-10-17", off: [0] }))).toEqual([]);   // Sun 18 Oct
  });
  it("doesn't count a disconnect day as a silent one", () => {
    // Last capture Sat 17, Sunday off, Monday 19 evening: one ordinary nudge, not a catch-up.
    expect(dueNudges(base("2026-10-19T21:31:00", { lastEntryDay: "2026-10-17", off: [0] }))[0].title).toBe("60 seconds: what happened today?");
    expect(dueNudges(base("2026-10-19T21:31:00", { lastEntryDay: "2026-10-17" }))[0].title).toMatch(/^No backlog/);
  });
});

describe("monthly review (A9)", () => {
  it("goes out on the 1st at the review time once last month's review is built", () => {
    expect(kinds(base("2026-11-01T18:01:00", { enteredToday: true, monthReady: true }))).toContain("month");
    expect(kinds(base("2026-11-02T18:01:00", { enteredToday: true, monthReady: true }))).not.toContain("month");
    expect(kinds(base("2026-11-01T18:01:00", { enteredToday: true, monthReady: false }))).not.toContain("month");
  });
});
