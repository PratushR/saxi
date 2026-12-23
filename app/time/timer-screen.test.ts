import { afterEach, expect, it, vi } from "vitest";
import type { Task } from "@/lib/tasks";
import { localDay } from "@/lib/time";
import { fetchStartOn } from "./timer-screen";

const today = localDay();
const task = (id: string, o: Partial<Task> = {}) =>
  ({ id, title: id, project_id: null, parent_id: null, kind: "task", status: "open", due_date: null, position: 0, repeat: null, times_pushed: 0, started_at: "2026-10-10T10:00:00Z", ...o }) as Task;
const tasks = [
  task("order", { kind: "goal", repeat: { every: 1, unit: "week" }, project_id: "videos", due_date: today }),
  task("Record video 2", { project_id: "videos" }), task("invoice"), task("call", { due_date: today }),
];
const offers = async (order: unknown, rows = tasks) => {
  vi.stubGlobal("fetch", async () => Response.json({ tasks: rows, lists: [], picks: ["invoice"], order }));
  return (await fetchStartOn())!.map((r) => r.task.title);
};
afterEach(() => { vi.unstubAllGlobals(); });

it("the timer's quick starts: with an order its next piece comes first, never its own row, and nothing instead when it has none", async () => {
  expect(await offers({ picks: [] })).toEqual(["Record video 2", "invoice", "call"]);
  expect(await offers({ picks: [] }, [...tasks.filter((t) => t.id !== "Record video 2"), task("Edit video 2", { project_id: "videos" })])).toEqual(["invoice", "call"]);
  expect(await offers(null)).toEqual(["invoice", "order", "call"]);                // no order: a goal due today is offered as before
});
