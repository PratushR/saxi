// The Timeline's five levels (his board feedback, 31 Oct): Day · Week · Month · Year · Life. Pinch out goes up a level;
// pinch in, or a tap on a node or a card, goes down. Periods and addresses live here so the page, the gestures and the
// digest tools (tools/timeline-pull.ts, timeline-apply.ts) agree on them.
import { addDays, weekStart } from "@/lib/time";

export const LEVELS = ["day", "week", "month", "year", "life"] as const;
export type Level = (typeof LEVELS)[number];
/** What a digest can be written for: every level but Life, which is its years. */
export type Scope = Exclude<Level, "life">;

export const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
export const monthEnd = (d: string) => addDays(monthStart(addDays(monthStart(d), 32)), -1);
export const yearStart = (d: string) => `${d.slice(0, 4)}-01-01`;

/** The first and last day of the period at `at`. Life runs from 1 Jan of the year he started (`since`) to the end of this year. */
export function period(level: Level, at: string, since: string, today: string): { from: string; last: string } {
  switch (level) {
    case "day": return { from: at, last: at };
    case "week": { const from = weekStart(at); return { from, last: addDays(from, 6) }; }
    case "month": return { from: monthStart(at), last: monthEnd(at) };
    case "year": return { from: yearStart(at), last: `${at.slice(0, 4)}-12-31` };
    case "life": return { from: yearStart(since < today ? since : today), last: `${today.slice(0, 4)}-12-31` };
  }
}

/** A digest's key: the day, the week's Monday, the month's 1st, 1 Jan. */
export const periodKey = (scope: Scope, d: string) =>
  scope === "day" ? d : scope === "week" ? weekStart(d) : scope === "month" ? monthStart(d) : yearStart(d);

/** The day a period hands to another level: today while it's inside, else its last day, never later than today. */
export const anchor = (from: string, last: string, today: string) => (today >= from && today <= last ? today : last < today ? last : from);

/** The Timeline's address for a level at a day. Week, at today, is the plain /timeline. */
export function timelineHref(level: Level, at: string, today: string): string {
  if (level === "day") return `/timeline?day=${at}`;
  const q = new URLSearchParams();
  if (level !== "week") q.set("view", level);
  if (at !== today && level !== "life") q.set("at", at);
  return `/timeline${q.size ? `?${q}` : ""}`;
}

export const levelUp = (l: Level): Level | null => LEVELS[LEVELS.indexOf(l) + 1] ?? null;
export const levelDown = (l: Level): Level | null => LEVELS[LEVELS.indexOf(l) - 1] ?? null;
