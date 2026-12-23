// The dashboard's arithmetic (Today, Timeline, Projects, the weekly review): pure, from rows the screens load.
// BUILD_PLAN "Metric definitions"; all days are local days from lib/time.ts.
import { addDays, dayOfWeek, daysBetween, localDay, weekStart } from "@/lib/time";

/**
 * How far back "last touched" looks: one number for every screen that says it, or two of them name different days.
 * ponytail: a project left alone for longer reads as never touched; ask for each project's newest row once someone has one.
 */
export const BACK_DAYS = 120;

/**
 * The latest local day each project was touched: anything on its timeline, or time tracked on it. A task moved or
 * dropped is no work on its project, so it doesn't count; a new task does, or a new project would look untouched.
 */
export function lastTouched(
  events: { occurred_on: string; type: string; project_id: string | null }[],
  sessions: { started_at: string; project_id: string | null }[],
): Map<string, string> {
  const last = new Map<string, string>();
  const see = (id: string | null, day: string) => {
    if (id && (last.get(id) ?? "") < day) last.set(id, day);
  };
  for (const e of events) if (e.type !== "pushed" && e.type !== "dropped") see(e.project_id, e.occurred_on);
  for (const s of sessions) see(s.project_id, localDay(new Date(s.started_at)));
  return last;
}

export type Age = "fresh" | "aging" | "stale";

/** BUILD_PLAN's aging bar, green → amber → grey (never red): touched within 2 days, within `staleAfter`, or longer ago (or never). */
export function aging(days: number | null, staleAfter: number): Age {
  if (days === null || days > staleAfter) return "stale";
  return days <= 2 ? "fresh" : "aging";
}

/** How full a heatmap cell is: 0 for nothing, then 1-2, 3-5, 6-9, 10 or more things in a day. */
export const level = (count: number) => (count <= 0 ? 0 : count <= 2 ? 1 : count <= 5 ? 2 : count <= 9 ? 3 : 4);

export type Cell = { day: string; count: number; level: number; future: boolean };

/** The heatmap: `weeks` columns, Monday to Sunday, the last one this week (days after today are `future`). */
export function heatmap(counts: Map<string, number>, today: string, weeks = 12): Cell[][] {
  const first = addDays(weekStart(today), -7 * (weeks - 1));
  return Array.from({ length: weeks }, (_, w) => Array.from({ length: 7 }, (_, d) => {
    const day = addDays(first, w * 7 + d);
    const count = counts.get(day) ?? 0;
    return { day, count, level: level(count), future: day > today };
  }));
}

/** Days from `day` until `today` (0 = today), or null for never. */
export const since = (day: string | undefined, today: string) => (day ? daysBetween(day, today) : null);

/** A receipt saved before CP-44 whose title came back empty kept the op's name ("log_done"): nothing to show. */
export const opNameOnly = (text: string) => /^[a-z]+_[a-z_]+$/.test(text.trim());

/**
 * A debrief summary's first sentence, without the person's own first name in front: "Pat spent the day on X. They…" →
 * "Spent the day on X." A summary written before they gave a name starts with "The user", which goes the same way.
 */
export function essence(summary: string | null | undefined, name = ""): string {
  const first = (summary ?? "").trim().match(/^.+?[.!?](?=\s|$)/)?.[0] ?? (summary ?? "").trim();
  const lead = [name.trim(), "The user"].find((n) => n && first.toLowerCase().startsWith(`${n.toLowerCase()} `));
  const bare = lead ? first.slice(lead.length).trimStart() : first;
  return bare ? bare[0].toUpperCase() + bare.slice(1) : "";
}

export type Sync = { done: number; of: number; pct: number | null };

/**
 * The Timeline's sync (his pick, 31 Oct: days with a debrief): of the days so far, the share Saxi witnessed. A
 * disconnect day (his weekly detox, `off` as 0 = Sunday … 6) and today before its debrief don't count against it;
 * either one counts in full once he does debrief. Days before his first capture (`since`) don't count. `pct` is null
 * when no day counts yet.
 */
export function sync(days: string[], debriefed: Set<string>, today: string, off: number[], since = ""): Sync {
  let done = 0;
  let of = 0;
  for (const d of days) {
    if (d > today || d < since) continue;
    if (debriefed.has(d)) { done++; of++; } else if (d < today && !off.includes(dayOfWeek(d))) of++;
  }
  return { done, of, pct: of ? Math.round((done / of) * 100) : null };
}

/** The month's calendar: Monday-first weeks covering the month, days outside it as null. */
export function monthGrid(month: string): (string | null)[][] {
  const first = `${month.slice(0, 7)}-01`;
  const next = addDays(first, 32).slice(0, 7);
  const weeks: (string | null)[][] = [];
  for (let start = weekStart(first); start.slice(0, 7) <= month.slice(0, 7) && start < `${next}-01`; start = addDays(start, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => {
      const day = addDays(start, i);
      return day.slice(0, 7) === month.slice(0, 7) ? day : null;
    }));
  }
  return weeks;
}
