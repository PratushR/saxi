import { describe, expect, it } from "vitest";
import { plan } from "./import-google-tasks";

const now = new Date("2026-10-10T12:00:00Z");
const takeout = {
  kind: "tasks#taskLists",
  items: [
    {
      id: "L1", title: "My Tasks", items: [
        { id: "a", title: "Second", position: "00000000000000000002", status: "needsAction", due: "2026-10-12T00:00:00.000Z" },
        { id: "b", title: "First", position: "00000000000000000001", status: "needsAction", notes: "  some notes " },
        { id: "c", title: "Sub of first", parent: "b", position: "00000000000000000001", status: "needsAction" },
        { id: "d", title: "Done last week", status: "completed", completed: "2026-10-05T09:00:00.000Z" },
        { id: "e", title: "Done long ago", status: "completed", completed: "2026-06-01T09:00:00.000Z" },
        { id: "f", title: "Deleted", deleted: true, status: "needsAction" },
        { id: "g", title: "   ", status: "needsAction" },
      ],
    },
    { id: "L2", title: "Shopping", items: [{ id: "h", title: "Milk", status: "needsAction" }] },
  ],
};

describe("Google Tasks import plan", () => {
  const p = plan(takeout, now);
  it("keeps open tasks and recent done ones; skips old done, deleted and blank", () =>
    expect(p.map((t) => t.title)).toEqual(["First", "Second", "Done last week", "Sub of first", "Milk"]));
  it("My Tasks maps to no list, other lists by name", () =>
    expect([p[0].list, p.find((t) => t.title === "Milk")?.list]).toEqual([null, "Shopping"]));
  it("keeps parents, order, dates and trimmed notes", () => {
    expect(p.find((t) => t.title === "Sub of first")?.parent).toBe("b");
    expect(p.find((t) => t.title === "Second")).toMatchObject({ due_date: "2026-10-12", position: 3 });
    expect(p[0].notes).toBe("some notes");
    expect(p.find((t) => t.title === "Done last week")).toMatchObject({ status: "done", completed_at: "2026-10-05T09:00:00.000Z" });
  });
});
