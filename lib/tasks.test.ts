import { describe, expect, it } from "vitest";
import { clock, doneTasks, dueLabel, needsDecision, openTree, repeatLabel, sections, steps, type Task } from "./tasks";

let n = 0;
const task = (o: Partial<Task>): Task => ({
  id: `t${++n}`, title: "x", notes: null, project_id: null, parent_id: null, kind: "task", committed_to: null,
  status: "open", due_date: null, due_time: null, starred: false, position: 0, repeat: null, times_pushed: 0, decided_pushes: 0,
  started_at: `2026-10-10T10:00:0${n % 10}Z`, completed_at: null, ...o,
});

describe("openTree", () => {
  const a = task({ title: "a", position: 2 });
  const b = task({ title: "b", position: 1, due_date: "2026-10-12" });
  const sub = task({ title: "sub", parent_id: a.id });
  const other = task({ title: "other list", project_id: "p", starred: true });
  const done = task({ title: "done", status: "done", completed_at: "2026-10-10T12:00:00Z" });
  const all = [a, b, sub, other, done];

  it("My order: by position, subtasks under their parent, other lists and done tasks left out", () =>
    expect(openTree(all, null, "mine").map((g) => [g.task.title, g.subtasks.map((s) => s.title)])).toEqual([["b", []], ["a", ["sub"]]]));
  it("Date: dated first", () =>
    expect(openTree([a, task({ title: "later", due_date: "2026-10-20" }), b], null, "date").map((g) => g.task.title)).toEqual(["b", "later", "a"]));
  it("a subtask whose parent is done shows on its own", () =>
    expect(openTree([task({ id: "p1", status: "done" }), task({ title: "orphan", parent_id: "p1" })], null, "mine").map((g) => g.task.title)).toEqual(["orphan"]));
  it("done tasks list separately", () => expect(doneTasks(all, null).map((t) => t.title)).toEqual(["done"]));
});

describe("sections (All tasks, by when)", () => {
  const today = "2026-10-12";
  const t = (title: string, o: Partial<Task> = {}) => task({ id: title, title, ...o });
  const all = [
    t("slipped", { due_date: "2026-10-09" }),
    t("due today", { due_date: today, due_time: "18:00:00" }),
    t("due today early", { due_date: today, due_time: "09:00:00" }),
    t("picked, no date"),
    t("picked, slipped", { due_date: "2026-10-01" }),
    t("later", { due_date: "2026-10-20" }),
    t("sooner", { due_date: "2026-10-15" }),
    t("anytime old", { position: 2 }),
    t("anytime new", { position: 1 }),
    t("step", { parent_id: "anytime old" }),
    t("picked step", { parent_id: "anytime old" }),
    t("done today", { status: "done", completed_at: "2026-10-12T06:00:00Z" }),
    t("done 1 a.m.", { status: "done", completed_at: "2026-10-12T20:00:00Z" }),     // 01:30 IST Tuesday: still Monday
    t("done last week", { status: "done", completed_at: "2026-10-10T06:00:00Z" }),
    t("dropped", { status: "dropped", due_date: "2026-10-01" }),
  ];
  const s = sections(all, ["picked, slipped", "picked step", "picked, no date"], today);
  const titles = (x: Task[]) => x.map((y) => y.title);
  it("a passed day needs a decision, unless it's picked", () => expect(titles(s.decide)).toEqual(["slipped"]));
  it("Today: picks in their order (a step too), then due today by time", () =>
    expect(titles(s.today)).toEqual(["picked, slipped", "picked step", "picked, no date", "due today early", "due today"]));
  it("Upcoming: soonest first", () => expect(titles(s.upcoming)).toEqual(["sooner", "later"]));
  it("Anytime: newest first; steps stay inside their task", () => expect(titles(s.anytime)).toEqual(["anytime new", "anytime old"]));
  it("done today counts the 04:00 day; the week starts Monday", () => {
    expect(titles(s.doneToday)).toEqual(["done 1 a.m.", "done today"]);
    expect(s.doneThisWeek).toBe(2);
  });
  it("steps count done and open, not dropped", () => {
    const kids = [t("p"), t("a", { parent_id: "p", status: "done" }), t("b", { parent_id: "p" }), t("c", { parent_id: "p", status: "dropped" })];
    expect(steps(kids, "p")).toEqual({ done: 1, total: 2 });
  });
});

describe("needs a decision: moved 3 times", () => {
  const today = "2026-10-12";
  it("asks once a task has moved 3 times, even with a date ahead", () => {
    expect(needsDecision(task({ due_date: "2026-10-20", times_pushed: 3 }), today)).toBe(true);
    expect(needsDecision(task({ due_date: "2026-10-20", times_pushed: 2 }), today)).toBe(false);
  });
  it("a decision resets the count: it asks again after 3 more moves", () => {
    expect(needsDecision(task({ due_date: "2026-10-20", times_pushed: 4, decided_pushes: 4 }), today)).toBe(false);
    expect(needsDecision(task({ due_date: "2026-10-20", times_pushed: 7, decided_pushes: 4 }), today)).toBe(true);
  });
  it("done and dropped tasks never ask", () => {
    expect(needsDecision(task({ status: "done", due_date: "2026-10-01", times_pushed: 5 }), today)).toBe(false);
  });
  it("sections: a moved task needs a decision and keeps its place in Upcoming", () => {
    const moved = task({ id: "m", title: "moved", due_date: "2026-10-20", times_pushed: 3 });
    const s = sections([moved], [], today);
    expect(s.decide.map((t) => t.title)).toEqual(["moved"]);
    expect(s.upcoming.map((t) => t.title)).toEqual(["moved"]);
  });
});

describe("labels", () => {
  it("due chip", () => {
    expect(dueLabel({ due_date: "2026-10-11", due_time: "17:30:00" }, "2026-10-10")).toEqual({ text: "Tomorrow 5:30 pm", past: false });
    expect(dueLabel({ due_date: "2026-10-06", due_time: null }, "2026-10-10")).toEqual({ text: "Tue 6 Oct", past: true });
    expect(dueLabel({ due_date: null, due_time: null }, "2026-10-10")).toBeNull();
  });
  it("clock and repeat", () => {
    expect(clock("00:05:00")).toBe("12:05 am");
    expect(repeatLabel({ every: 2, unit: "week" })).toBe("Every 2 weeks");
  });
});
