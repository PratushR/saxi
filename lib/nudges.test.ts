import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { dueNudges, type NudgeState } from "./nudges";
import { loadNudgeState, type Settings } from "./tick/nudges";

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
  it("doesn't name the task yesterday's message named: the next one in line, or none", () => {
    const [post, bank] = [{ title: "Write launch post", times: 4 }, { title: "Call the bank", times: 3 }];
    const saidYesterday = "“Write launch post” moved 3 times. Break it down or drop it?";
    const brief = (more: Partial<NudgeState>) => dueNudges(base("2026-10-13T08:31:00", { saidYesterday, ...more }))[0];
    expect(brief({ slipping: [post, bank] })).toMatchObject({ title: "Today", body: "“Call the bank” moved 3 times. Break it down or drop it?" });
    expect(brief({ slipping: [post], picks: 1 })).toMatchObject({ title: "Today: 1 pick.", body: "" });
    expect(brief({ slipping: [post] })).toBeUndefined();                  // nothing left to say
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
  it("sends no morning message on a disconnect day; the review still goes", () => {
    expect(kinds(base("2026-10-18T08:31:00", { picks: 2, off: [0] }))).toEqual([]);
    expect(kinds(base("2026-10-18T18:05:00", { reviewReady: true, off: [0] }))).toEqual(["review"]);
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

// The loader's database, in memory: its filters, order and limit do what they say. Rows without an owner are u1's.
type Row = Record<string, unknown>;
function fakeDb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    let rows: Row[] = (tables[table] ?? []).map((r) => ({ user_id: "u1", ...r })), one = false;
    const where = (test: (a: string, b: string) => boolean) => (column: string, b: unknown) => {
      rows = rows.filter((r) => r[column] != null && test(String(r[column]), String(b)));
      return q;
    };
    const q: Row = {
      select: () => q,
      eq: where((a, b) => a === b), neq: where((a, b) => a !== b), gte: where((a, b) => a >= b), lt: where((a, b) => a < b),
      in: (column: string, any: unknown[]) => { rows = rows.filter((r) => any.includes(r[column])); return q; },
      order: (column: string, how = { ascending: true }) => {
        rows = [...rows].sort((a, b) => String(a[column]).localeCompare(String(b[column])) * (how.ascending ? 1 : -1));
        return q;
      },
      limit: (n: number) => { rows = rows.slice(0, n); return q; },
      maybeSingle: () => { one = true; return q; },
      then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: one ? rows[0] ?? null : rows, error: null }).then(ok),
    };
    return q;
  };
  return { from } as unknown as SupabaseClient;
}
const settings: Settings = {
  user_id: "u1", morning_brief_at: "08:30:00", debrief_nudge_at: "21:30:00", weekly_review_dow: 0, weekly_review_at: "18:00:00",
  stale_after_days: 7, audio_retention_days: 30, disconnect_days: [0],
};

describe("what the tick loads", () => {
  it("knows what went out today, and what yesterday's morning message said", async () => {
    const said = "“Write launch post” moved 3 times. Break it down or drop it?";
    const db = fakeDb({ nudges_log: [
      { kind: "morning", day: "2026-10-11", body: "“Call the bank” moved 3 times. Break it down or drop it?", sent: 1 },
      { kind: "morning", day: "2026-10-12", body: said, sent: 2 }, { kind: "evening", day: "2026-10-12", body: "", sent: 1 },
      { kind: "review", day: "2026-10-13", body: "", sent: 1 }, { kind: "evening", day: "2026-10-13", body: "", sent: 1, user_id: "u2" },
    ] });
    expect(await loadNudgeState(db, settings, ist("2026-10-13T08:31:00"))).toMatchObject({ sent: ["review"], saidYesterday: said, off: [0] });
    expect((await loadNudgeState(db, settings, ist("2026-10-14T08:31:00"))).saidYesterday).toBeUndefined();   // none went out the day before
  });
  it("a morning message that reached no device said nothing: the next one may name its task", async () => {
    const lost = { kind: "morning", body: "“Write launch post” moved 3 times. Break it down or drop it?", sent: 0 };
    const db = fakeDb({ nudges_log: [{ ...lost, day: "2026-10-12" }, { ...lost, day: "2026-10-13" }] });
    expect(await loadNudgeState(db, settings, ist("2026-10-13T08:31:00"))).toMatchObject({ sent: ["morning"], saidYesterday: undefined });   // today's still counts as sent
  });
});
