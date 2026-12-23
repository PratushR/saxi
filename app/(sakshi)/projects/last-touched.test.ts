// When a project was last touched, as its three readers load it: the list, the project's own page and the weekly review.
import type { SupabaseClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { buildReview } from "@/lib/review/build";
import { loadWeek } from "@/lib/review/load";
import { addDays, onDayAt } from "@/lib/time";
import ProjectPage from "./[id]/page";
import ProjectsPage from "./page";

type Row = Record<string, string | null>;
const KEEP: Record<string, (a: string, b: string) => boolean> = { eq: (a, b) => a === b, gte: (a, b) => a >= b, lte: (a, b) => a <= b, lt: (a, b) => a < b };
let tables: Record<string, Row[]> = {};
/** Filters, sorts, and hands out 1,000 rows at most, whatever .limit() asks for: like the real one (max_rows in supabase/config.toml). */
const db = {
  from(table: string) {
    let rows = tables[table] ?? [];
    let one = false;
    const q: object = new Proxy({}, {
      get: (_, op: string) => op === "then"
        ? (done: (r: unknown) => void) => done({ data: one ? rows[0] ?? null : rows.slice(0, 1000), error: null })
        : (column: string, value: string | { ascending?: boolean }) => {
          if (op === "maybeSingle") one = true;
          if (op in KEEP) rows = rows.filter((r) => !(column in r) || KEEP[op](r[column]!, value as string));
          if (op === "order" && (value as { ascending?: boolean })?.ascending === false) rows = [...rows].sort((a, b) => b[column]!.localeCompare(a[column]!));
          return q;
        },
    });
    return q;
  },
};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db, getUserId: async () => "pat" }));   // hoisted above the imports

const TODAY = "2027-01-30";                                    // a Saturday
const [SITE, SHOP] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
const session = (project_id: string, daysAgo: number, clock: string): Row => {
  const at = onDayAt(addDays(TODAY, -daysAgo), clock);
  return { project_id, started_at: at.toISOString(), ended_at: new Date(at.getTime() + 20 * 60_000).toISOString() };
};
const words = async (page: Promise<React.ReactElement>) => renderToStaticMarkup(await page).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

beforeAll(() => { vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(onDayAt(TODAY, "18:05")); });
afterAll(() => { vi.useRealTimers(); });

it("past 1,000 rows the newest still count: what was worked on this week is not quiet, and the week has its hours", async () => {
  const line = (project_id: string, daysAgo: number): Row => ({ project_id, type: "progress", text: "A step", occurred_on: addDays(TODAY, -daysAgo) });
  tables = {
    projects: [{ id: SITE, name: "Northwind site", status: "active" }, { id: SHOP, name: "Shop", status: "active" }],
    // Oldest first, as the database returns them when nothing asks for an order: ten sessions a day for 115 days, 1,002 lines.
    time_sessions: Array.from({ length: 1150 }, (_, i) => session(SITE, 116 - Math.floor(i / 10), `1${i % 10}:00`)),
    events: [line(SHOP, 100), ...Array.from({ length: 1000 }, () => line(SITE, 50)), line(SHOP, 3)],
  };
  const review = buildReview(await loadWeek(db as unknown as SupabaseClient, "pat", addDays(TODAY, -6), TODAY));
  expect([review.headline, review.quiet]).toEqual(["16h 40m tracked", []]);
  const list = await words(ProjectsPage());
  expect(list).toContain("Northwind site 2 days ago");
  expect(list).toContain("Shop 3 days ago");
});

it("the list and the project's own page name the same day, also when the last work is older than the page's 90 days", async () => {
  tables = {
    projects: [{ id: SHOP, name: "Shop", status: "active" }],
    time_sessions: [session(SHOP, 95, "10:00")],
    events: [
      { id: "done", project_id: SHOP, type: "done", text: "Sent the invoice", occurred_on: addDays(TODAY, -95), source: "debrief" },
      { id: "moved", project_id: SHOP, type: "pushed", text: "Write the offer", occurred_on: addDays(TODAY, -12), source: "debrief" },
    ],
  };
  expect(await words(ProjectsPage())).toContain("Shop 95 days ago");
  const page = await words(ProjectPage({ params: Promise.resolve({ id: SHOP }), searchParams: Promise.resolve({}) }));
  expect(page).toContain("Touched 95 days ago");
  const timeline = page.slice(page.indexOf("Last 90 days"));
  expect(timeline).toContain("Write the offer");
  expect(timeline).not.toMatch(/Sent the invoice|tracked/);
});
