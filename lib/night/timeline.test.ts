import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { addDays, localDay } from "@/lib/time";
import { periodKey } from "@/lib/timeline";
import { pullTimeline } from "./timeline";

// A fake database: each table answers its rows (or, after maybeSingle, its one row).
const fake = (lists: Record<string, unknown[]>, single: Record<string, unknown> = {}) => ({
  from(table: string) {
    let one = false;
    const q: object = new Proxy({}, {
      get: (_, op) => op === "then"
        ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: one ? single[table] ?? null : lists[table] ?? [], error: null }).then(ok)
        : () => { if (op === "maybeSingle") one = true; return q; },
    });
    return q;
  },
}) as unknown as SupabaseClient;

describe("the Timeline's words and Reps' counts", () => {
  const today = localDay();
  const [d0, d1] = [addDays(today, -2), addDays(today, -1)];
  const reps = (day: string, n: number) => ({ occurred_on: day, type: "note", text: `Affirmations: ${n} reps`, project_id: null, source: "system", external_ref: `reps:affirmations:${day}` });

  it("are the story's to mention, never the ledger, and never a reason to write a day by themselves", async () => {
    const db = fake({
      events: [
        reps(d0, 50),
        { occurred_on: d1, type: "done", text: "Shipped the reps route", project_id: null, source: "tasks", external_ref: null },
        { occurred_on: d1, type: "note", text: "Call the bank", project_id: null, source: "debrief", external_ref: null },
        reps(d1, 108),
      ],
    }, { entries: { entry_day: d0 } });
    const pull = await pullTimeline(db, "u1");
    expect(pull.day.map((d) => d.period)).toEqual([d1]);       // d0 had only its reps: no words wanted
    expect(pull.day[0]).toMatchObject({
      need: true, ledger: ["done: Shipped the reps route", "note: Call the bank"], practice: ["Affirmations: 108 reps"],
    });
  });
});

it("a week gets its own done, win and decision lines, and no notes or Reps counts", async () => {
  const day = addDays(localDay(), -1);
  const event = (type: string, text: string, extra = {}) => ({ occurred_on: day, type, text, project_id: null, source: "debrief", external_ref: null, ...extra });
  const pull = await pullTimeline(fake({
    projects: [{ id: "p1", name: "Northwind" }],
    events: [event("done", "Sent the offer", { project_id: "p1" }), event("note", "Call the bank"), event("decision", "One offer until March"),
      event("note", "Affirmations: 50 reps", { source: "system", external_ref: "reps:affirmations" })],
  }, { entries: { entry_day: day } }), "u1");
  expect(pull.week.find((w) => w.period === periodKey("week", day))?.ledger).toEqual(["done: Sent the offer [Northwind]", "decision: One offer until March"]);
});
