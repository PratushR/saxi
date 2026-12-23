import type { SupabaseClient } from "@supabase/supabase-js";
import { expect, it } from "vitest";
import { agenda } from "./context";
import { loadAnswerData } from "./load";

// The picks, as the database hands them out for the days it is asked for; every other table is empty.
const db = (focus: { day: string; rank: number; item: { title: string } }[]) => ({
  from(table: string) {
    let rows = table === "focus" ? focus : [];
    const q: object = new Proxy({}, {
      get: (_, op) => op === "then"
        ? (done: (r: unknown) => void) => done({ data: rows, error: null })
        : (column: string, value: string) => {
          if (column === "day" && op !== "order") rows = rows.filter((r) => (op === "gte" ? r.day >= value : op === "lte" ? r.day <= value : value.includes(r.day)));
          return q;
        },
    });
    return q;
  },
}) as unknown as SupabaseClient;

it("knows the picks of every day in the calendar: a review's are for Monday when Sunday is off", async () => {
  const picks = ["2026-10-09", "2026-10-11", "2026-10-12", "2026-10-24", "2026-10-25"].map((day) => ({ day, rank: 1, item: { title: `Task ${day.slice(8)}` } }));
  const data = await loadAnswerData(db(picks), "pat", new Date("2026-10-10T21:00:00+05:30"));   // Saturday
  expect(agenda(data, "2026-10-10").split("\n").filter((l) => l.includes("picked"))).toEqual([
    "2026-10-11 Sun (tomorrow): tasks picked for Sunday the 11th: Task 11",
    "2026-10-12 Mon: tasks picked for Monday the 12th: Task 12",
    "2026-10-24 Sat: tasks picked for Saturday the 24th: Task 24",
  ]);
});
