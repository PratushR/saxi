import { describe, expect, it } from "vitest";
import { clock, doneTasks, dueLabel, needsDecision, openTree, repeatLabel, sections, steps, type Order, type Task } from "./tasks";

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

describe("sections with an order", () => {
  const today = "2026-10-14";                                                   // a Wednesday
  const t = (title: string, o: Partial<Task> = {}) => task({ id: title, title, ...o });
  const video = (title: string, o: Partial<Task> = {}) => t(title, { project_id: "videos", ...o });
  const goal = (due_date: string, o: Partial<Task> = {}) =>
    video("order", { kind: "goal", repeat: { every: 1, unit: "week" }, due_date, ...o });
  const rest = [
    video("Record video 2", { due_date: "2026-10-12", times_pushed: 4 }),
    video("Record video 3", { due_date: "2026-10-20", times_pushed: 3 }),
    video("Record the shorts", { position: 1 }),
    t("invoice", { project_id: "northwind", due_date: "2026-10-13" }),
    t("call", { due_date: today }),
  ];
  const open = [goal("2026-10-16"), ...rest];
  const row = (day: string, item_id: string, rank = 1) => ({ day, rank, item_id });
  const titles = (x: Task[]) => x.map((y) => y.title);
  const view = (tasks: Task[], picks: string[], order?: Order | null, day = today) => {
    const s = sections(tasks, picks, day, order);
    return { decide: titles(s.decide), today: titles(s.today), upcoming: titles(s.upcoming), anytime: titles(s.anytime) };
  };

  it("without one, or with the switch on and no such goal, nothing changes", () => {
    const before = { decide: ["Record video 2", "invoice", "Record video 3"], today: ["Record the shorts", "call"], upcoming: ["order", "Record video 3"], anytime: [] };
    expect(view(open, ["Record the shorts"])).toEqual(before);
    expect(view(open, ["Record the shorts"], null)).toEqual(before);
    const { upcoming, ...same } = view(rest, ["Record the shorts"], { picks: [row(today, "Record the shorts")] });
    expect({ ...same, upcoming: ["order", ...upcoming] }).toEqual(before);
  });
  it("the week isn't won: its row, then the piece they do next, moved up from the picks, then the other picks and what's due", () =>
    expect(view(open, ["invoice", "Record the shorts"], { picks: [row(today, "invoice"), row(today, "Record the shorts", 2)] })).toEqual(
      { decide: [], today: ["order", "Record the shorts", "invoice", "call"], upcoming: ["Record video 3"], anytime: ["Record video 2"] }));
  it("a piece that isn't picked today is added, and shows nowhere else", () => {
    expect(view(open, ["invoice"], { picks: [row("2026-10-13", "Record video 2"), row(today, "invoice")] })).toEqual(
      { decide: [], today: ["order", "Record video 2", "invoice", "call"], upcoming: ["Record video 3"], anytime: ["Record the shorts"] });
    expect(view([goal("2026-10-16"), rest[1]], [], { picks: [] })).toEqual({ decide: [], today: ["order", "Record video 3"], upcoming: [], anytime: [] });
  });
  it("an outline, a script or an edit is never the piece: picked, it keeps its place among the picks, and with no piece the order's row leads alone", () => {
    const others = [video("Flesh out the video 2 outline", { due_date: "2026-10-12" }), video("Finalize the script"), video("Edit the shorts", { position: 1 })];
    const picks = ["invoice", "Flesh out the video 2 outline", "Finalize the script"];
    const picked = { picks: picks.map((id, i) => row(today, id, i + 1)) };
    expect(view([...open, ...others], picks, picked).today).toEqual(["order", "Record video 2", ...picks, "call"]);
    expect(view([goal("2026-10-16"), ...rest.slice(3), ...others], picks, picked)).toEqual({ decide: [], today: ["order", ...picks, "call"], upcoming: [], anytime: ["Edit the shorts"] });
  });
  it("a publishing waits in Upcoming for its day and in Anytime for its own recording; then it is the piece", () => {
    const all = [...open, video("Publish video 1", { due_date: "2026-10-15" }), video("Publish the shorts", { position: 2 })];
    expect(view(all, [], { picks: [] })).toEqual(
      { decide: ["invoice"], today: ["order", "Record video 2", "call"], upcoming: ["Publish video 1", "Record video 3"], anytime: ["Record the shorts", "Publish the shorts"] });
    expect(view(all, [], { picks: [] }, "2026-10-15").today).toEqual(["order", "Publish video 1"]);
    expect(view(all.filter((x) => x.id !== "Record the shorts"), [], { picks: [] }).today).toEqual(["order", "Publish the shorts", "call"]);
  });
  it("a promise in its project keeps asking: past its day, and moved 3 times whatever its day; as the piece it leads Today and isn't asked about", () => {
    const promise = (title: string, o: Partial<Task>) => video(title, { kind: "commitment", committed_to: "Sam", ...o });
    const promises = [promise("Send Sam the video", { due_date: "2026-10-12" }), promise("Send Sam the plan", { due_date: "2026-10-21", times_pushed: 3 }), promise("Call Sam", { times_pushed: 3 })];
    expect(view([...open, ...promises], ["invoice"], { picks: [row(today, "invoice")] })).toEqual({
      decide: ["Send Sam the video", "Send Sam the plan", "Call Sam"], today: ["order", "Record video 2", "invoice", "call"],
      upcoming: ["Record video 3", "Send Sam the plan"], anytime: ["Call Sam", "Record the shorts"] });
    const piece = [goal("2026-10-16"), promise("Publish Sam's video", { due_date: "2026-10-13" })];
    expect(view(piece, [], { picks: [] })).toEqual({ decide: [], today: ["order", "Publish Sam's video"], upcoming: [], anytime: [] });
    expect(view(piece, ["Publish Sam's video"], { picks: [row(today, "Publish Sam's video")] })).toEqual({ decide: [], today: ["order", "Publish Sam's video"], upcoming: [], anytime: [] });
  });
  it.each([["on time", "2026-10-16"], ["days late", "2026-10-09"]])("ticked %s, it leaves Today at once and stays away when the copy for the week after comes; its work still never asks", (_, due) => {
    const ticked = goal(due, { id: "ticked", status: "done", completed_at: "2026-10-14T08:00:00Z" });
    const won = { decide: [], today: ["invoice", "call"], upcoming: ["Record video 3"], anytime: ["Record video 2", "Record the shorts"] };
    const picks = { picks: [row(today, "invoice")] };
    expect(view([ticked, ...rest], ["invoice"], picks)).toEqual(won);                              // before the reload: no copy yet
    expect(view([ticked, goal("2026-10-23"), ...rest], ["invoice"], picks)).toEqual({ ...won, upcoming: ["Record video 3", "order"] });
  });
  it("a piece they have begun stays the one: its picked step done, it doesn't give way to another", () => {
    const step = (o: Partial<Task>) => video("Set up the light", { parent_id: "Record the shorts", ...o });
    const picks = { picks: [row(today, "Set up the light")] };
    for (const o of [{}, { status: "done" as const, completed_at: "2026-10-14T08:00:00Z" }])
      expect(view([...open, step(o)], ["Set up the light"], picks).today.slice(0, 2)).toEqual(["order", "Record the shorts"]);
  });
  it("follows an untick and a pick at once, before the reload brings the new rows", () => {
    const picks = [row(today, "Record the shorts")];
    expect(view([...open, goal("2026-10-23", { id: "copy", title: "copy" })], ["Record the shorts"], { picks })).toEqual(
      { decide: ["invoice"], today: ["order", "Record the shorts", "call"], upcoming: ["Record video 3", "copy"], anytime: ["Record video 2"] });
    expect(view(open, ["Record video 2"], { picks }).today).toEqual(["order", "Record video 2", "call"]);       // picked just now, instead of the shorts
    expect(view(open.map((x) => (x.id === "Record the shorts" ? { ...x, status: "done" } : x)), ["Record the shorts"], { picks }).today).toEqual(["order", "Record video 2", "call"]);
  });
  it("last week's order, never ticked, still leads and never needs a decision", () =>
    expect(view([goal("2026-10-09", { times_pushed: 5 })], [], { picks: [] })).toEqual({ decide: [], today: ["order"], upcoming: [], anytime: [] }));
  it("a step of its work is never the piece: picked, it keeps its place; on its own past its day, it waits in Anytime", () => {
    const steps = [video("Record the hook", { parent_id: "Record the shorts" }), video("old step", { parent_id: "Record video 1", due_date: "2026-10-12" })];
    expect(view([goal("2026-10-16"), rest[2], ...steps, rest[3]], ["invoice", "Record the hook"], { picks: [row(today, "invoice"), row(today, "Record the hook", 2)] })).toEqual(
      { decide: [], today: ["order", "Record the shorts", "invoice", "Record the hook"], upcoming: [], anytime: ["old step"] });
  });
  it("a plain task steps back to Anytime 8 days past its day, not 7; a promise, in the order's project too, and a goal keep asking", () => {
    const old = [
      t("day 7", { due_date: "2026-10-07" }), t("day 8", { due_date: "2026-10-06", times_pushed: 5 }),
      t("promise", { kind: "commitment", committed_to: "Sam", due_date: "2026-09-01" }), t("goal", { kind: "goal", due_date: "2026-09-02" }),
      video("Send Sam the video", { kind: "commitment", due_date: "2026-09-03" }), t("moved a lot", { due_date: "2026-10-30", times_pushed: 3 }),
    ];
    const asks = ["promise", "goal", "Send Sam the video", "day 7", "moved a lot"];
    expect(view([goal("2026-10-16"), ...old], [], { picks: [] })).toEqual({ decide: asks, today: ["order"], upcoming: ["moved a lot"], anytime: ["day 8"] });
    expect(view([goal("2026-10-23"), ...old], [], { picks: [] })).toMatchObject({ decide: asks, anytime: ["day 8"] });             // the week is won: the same
    expect(view([goal("2026-10-16"), ...old], ["day 8"], { picks: [row(today, "day 8")] })).toMatchObject({ today: ["order", "day 8"], anytime: [] });
    for (const off of [view([goal("2026-10-16"), ...old], []), view(old, [], { picks: [] })])
      expect(off).toMatchObject({ decide: ["promise", "goal", "Send Sam the video", "day 8", "day 7", "moved a lot"], anytime: [] });                     // no order: it keeps asking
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
