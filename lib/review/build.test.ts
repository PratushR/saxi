import { describe, expect, it } from "vitest";
import { buildReview, headline, mergePicks, picksDay, reviewText, suggestPicks, type WeekInput } from "./build";

const ev = (occurred_on: string, type: string, text: string, project_id: string | null = null, extra: Partial<WeekInput["events"][number]> = {}) =>
  ({ occurred_on, type, text, project_id, item_id: null, meta: null, ...extra });
const open = (o: Partial<WeekInput["open"][number]> & { id: string; title: string }) =>
  ({ kind: "task", due_date: null, committed_to: null, times_pushed: 0, decided_pushes: 0, parent_id: null, ...o });

// The week Mon 5 Oct to Sun 11 Oct 2026; Monday's picks are for 12 Oct.
const week: WeekInput = {
  start: "2026-10-05", end: "2026-10-11",
  events: [
    ev("2026-10-06", "done", "Shipped the scoring step", "pr"),
    ev("2026-10-07", "done", "Fixed the invoice rounding", "inv"),
    ev("2026-10-08", "done", "Scoring step deployed", "pr"),
    ev("2026-10-09", "done", "Paid the electricity bill"),
    ev("2026-10-09", "win", "First paying client for the pipeline", "pr"),
    ev("2026-10-07", "pushed", "Write launch post", "cel", { item_id: "post", meta: { from: "2026-10-07", to: "2026-10-09" } }),
    ev("2026-10-09", "pushed", "Write launch post", "cel", { item_id: "post", meta: { from: "2026-10-09", to: "2026-10-13" } }),
    ev("2026-10-10", "decision", "Stay on Trello for the content board", null, { meta: { why: "it works", reopen_if: "file limits become a real problem" } }),
    ev("2026-10-10", "idea", "Debriefs could feed GEFN"),
  ],
  projects: [
    { id: "pr", name: "Northwind GTM pipeline", status: "active" },
    { id: "inv", name: "RDC invoicing", status: "active" },
    { id: "cel", name: "Content Engine Lab", status: "active" },
    { id: "office", name: "Office space search", status: "active" },
    { id: "gefn", name: "GEFN content engine", status: "active" },
  ],
  touched: new Map([["pr", "2026-10-09"], ["inv", "2026-10-07"], ["cel", "2026-10-09"], ["office", "2026-09-28"]]),
  time: [["pr", 5 * 3600], ["", 1800]],
  open: [
    open({ id: "post", title: "Write launch post", due_date: "2026-10-13", times_pushed: 3 }),
    open({ id: "demo", title: "Send demo video", kind: "commitment", committed_to: "the client", due_date: "2026-10-15" }),
    open({ id: "deploy", title: "Deploy scoring step", due_date: "2026-10-12" }),
    open({ id: "skool", title: "Skool welcome sequence", due_date: "2026-10-20" }),
    open({ id: "step", title: "Draft outline", parent_id: "post", due_date: "2026-10-12" }),
  ],
  meetings: [
    { starts_at: "2026-10-12T05:30:00Z", title: "Call with Northwind client", all_day: false },
    { starts_at: "2026-10-19T22:30:00Z", title: "Diwali trip", all_day: true },
  ],
  debriefDays: 5,
  staleAfter: 7,
  off: [],
};
const r = buildReview(week);

describe("buildReview", () => {
  it("describes the week in one line, never grading it", () => {
    expect(r.headline).toBe("4 done across 2 projects · 5h 30m tracked");
    expect(headline(0, 0, 0)).toBe("Nothing on the ledger this week.");
  });
  it("groups receipts by project, busiest first", () => {
    expect(r.done).toEqual([
      { project: "Northwind GTM pipeline", items: ["Shipped the scoring step", "Scoring step deployed"] },
      { project: "", items: ["Paid the electricity bill"] },
      { project: "RDC invoicing", items: ["Fixed the invoice rounding"] },
    ]);
  });
  it("lists what moved with how often it has moved in all, wins, decisions with their why, ideas", () => {
    expect(r.moved).toEqual([{ title: "Write launch post", times: 3 }]);
    expect(r.wins).toEqual(["First paying client for the pipeline"]);
    expect(r.decisions).toEqual([{ text: "Stay on Trello for the content board", why: "it works", reopen_if: "file limits become a real problem" }]);
    expect(r.ideas).toEqual(["Debriefs could feed GEFN"]);
  });
  it("names projects that went quiet, not ones never touched", () => {
    expect(r.quiet).toEqual([{ project: "Office space search", days: 13 }]);
  });
  it("adds up time by project", () => {
    expect(r.time).toEqual([{ project: "Northwind GTM pipeline", seconds: 18000 }, { project: "No project", seconds: 1800 }]);
    expect(r.counts).toMatchObject({ done: 4, projects: 2, wins: 1, moved: 1, decisions: 1, ideas: 1, seconds: 19800, debrief_days: 5 });
  });
  it("lays out the next two weeks: meetings first, then promises and dues; subtasks stay inside their task", () => {
    expect(r.next).toEqual([
      { day: "2026-10-12", items: [{ kind: "meeting", title: "Call with Northwind client", time: "11:00 am" }, { kind: "due", title: "Deploy scoring step" }] },
      { day: "2026-10-13", items: [{ kind: "due", title: "Write launch post" }] },
      { day: "2026-10-15", items: [{ kind: "promise", title: "Send demo video", who: "the client" }] },
      { day: "2026-10-20", items: [{ kind: "meeting", title: "Diwali trip" }, { kind: "due", title: "Skool welcome sequence" }] },
    ]);
  });
  it("suggests Monday's 3 from the coming week: promises first, then by date; a task moved 3 times waits for a decision", () => {
    expect(r.picks).toEqual([
      { id: "demo", title: "Send demo video", why: "promise to the client due Thu 15 Oct" },
      { id: "deploy", title: "Deploy scoring step", why: "due Mon 12 Oct" },
    ]);
  });
});

// A review on Saturday 10 October by someone whose Sundays are off.
describe("the day the picks are for", () => {
  it("is the first after the review that isn't a day off; once it has passed, today, but never a day off", () => {
    expect(picksDay("2026-10-11", [])).toBe("2026-10-12");
    expect(picksDay("2026-10-10", [0])).toBe("2026-10-12");
    expect(picksDay("2026-10-10", [0], "2026-10-11")).toBe("2026-10-12");      // Sunday: Monday is still to come
    expect(picksDay("2026-10-10", [0], "2026-10-14")).toBe("2026-10-14");      // Wednesday: today
    expect(picksDay("2026-10-10", [0, 3], "2026-10-14")).toBe("2026-10-15");   // Wednesday off too: Thursday
  });
  it("starts the week they are suggested from, each due day with its date (Sunday the 18th isn't tomorrow), goals left out", () => {
    const tasks = [
      open({ id: "sun", title: "Water the plants", due_date: "2026-10-11" }),
      open({ id: "goal", title: "Site live", kind: "goal", due_date: "2026-10-12" }),
      open({ id: "mon", title: "Deploy scoring step", due_date: "2026-10-12" }),
      open({ id: "next", title: "Send the invoice", due_date: "2026-10-18" }),
    ];
    const picks = (off: number[]) => suggestPicks({ end: "2026-10-10", off, open: tasks }).map((p) => `${p.id} ${p.why}`);
    expect(picks([0])).toEqual(["mon due Mon 12 Oct", "next due Sun 18 Oct"]);
    expect(picks([])).toEqual(["sun due Sun 11 Oct", "mon due Mon 12 Oct"]);
  });
});

describe("mergePicks (what the button makes of a day's picks)", () => {
  const stillOpen = ["a", "b", "c", "said", "said too"];
  it("three from the review are that day's 3", () =>
    expect(mergePicks(["a", "b", "c"], ["said"], stillOpen)).toEqual(["a", "b", "c"]));
  it("fewer leave what was already picked in the places left, each task once, done ones out", () => {
    expect(mergePicks(["a"], ["said", "said too"], stillOpen)).toEqual(["a", "said", "said too"]);
    expect(mergePicks(["a", "said"], ["ticked", "said", "said too"], stillOpen)).toEqual(["a", "said", "said too"]);
  });
});

describe("reviewText (talking a review through)", () => {
  it("lists what's in the review, picks with their item ids", () => {
    const t = reviewText(r, "The week 2026-10-05 to 2026-10-11");
    expect(t.split("\n")[0]).toBe(`The week 2026-10-05 to 2026-10-11: ${r.headline}`);
    for (const p of r.picks) expect(t).toContain(`[item_id ${p.id}]`);
  });
});
