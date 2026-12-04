// A time_sessions row as the app sees it, plus the report math. Client-safe: no server imports.
import { dayWindow, secondsInDay } from "@/lib/time";

export type Session = {
  id: string;
  started_at: string;
  ended_at: string | null;
  description: string | null;
  title: string | null;
  summary: string | null;
  project_id: string | null;
  project_suggestion: string | null;
  focus_level: number | null;
  effective_seconds: number | null;
  input_mode: "text" | "voice";
  ai_status: "pending" | "ok" | "failed" | "skipped";
  item_id: string | null;                       // the task it was started on
  item?: { title: string } | null;              // that task, on the running and just-stopped session
  auto: boolean;                                // filed by Saxi from what the PC had in front (automatic tracking)
};

export const SESSION_COLUMNS =
  "id, started_at, ended_at, description, title, summary, project_id, project_suggestion, focus_level, effective_seconds, input_mode, ai_status, item_id, auto";
/** The running (or just-stopped) session, with the title of the task it's on. */
export const RUNNING_COLUMNS = `${SESSION_COLUMNS}, item:items(title)`;

export type ProjectRef = { id: string; name: string; status: string; seconds: number };   // seconds = lifetime tracked

const end = (s: Pick<Session, "ended_at">, now: number) => (s.ended_at ? new Date(s.ended_at) : new Date(now));

/** Seconds elapsed for a finished session, or for a running one as of `now`. */
export function sessionSeconds(s: Pick<Session, "started_at" | "ended_at">, now = Date.now()): number {
  return Math.max(0, Math.round((end(s, now).getTime() - new Date(s.started_at).getTime()) / 1000));
}

export const newestFirst = (a: Session, b: Session) => Date.parse(b.started_at) - Date.parse(a.started_at);

/** Seconds per local day for the given days (sessions past 04:00 split between days). */
export function secondsPerDay(sessions: Session[], days: string[], now = Date.now()): number[] {
  return days.map((day) => sessions.reduce((sum, s) => sum + secondsInDay(new Date(s.started_at), end(s, now), day), 0));
}

/** Seconds per project inside the given days; key "" = no project. Biggest first. */
export function secondsByProject(sessions: Session[], days: string[], now = Date.now()): [string, number][] {
  const map = new Map<string, number>();
  for (const s of sessions) {
    const seconds = days.reduce((sum, day) => sum + secondsInDay(new Date(s.started_at), end(s, now), day), 0);
    if (seconds > 0) map.set(s.project_id ?? "", (map.get(s.project_id ?? "") ?? 0) + seconds);
  }
  return [...map].sort((a, b) => b[1] - a[1]);
}

/**
 * Colour slots 1-7 follow the project, not the view: the 7 projects with the most tracked time ever get the
 * hues (ties by name), so switching Today / 7 / 30 days never repaints anything. The rest share grey slot 0.
 */
export function projectSlots(projects: ProjectRef[]): Map<string, number> {
  const ranked = [...projects].sort((a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name));
  return new Map(ranked.map((p, i) => [p.id, i < 7 ? i + 1 : 0]));
}

export const slotColor = (slot: number) => (slot ? `var(--series-${slot})` : "var(--series-other)");

/** Focus is picked in 5 steps and stored on the 1-10 scale the reports use: step n is saved as 2n. */
export const focusStep = (level: number | null) => (level === null ? null : Math.min(5, Math.max(1, Math.round(level / 2))));

/**
 * The day strip on the Timer screen: each session (the running one up to now) as a block placed in percent of
 * dayWindow, the 3-hourly ticks, and where now is. A block is never thinner than 0.8% so a short one still shows.
 */
export function dayStrip(sessions: Session[], day: string, now = Date.now()) {
  const spans = sessions.map((s) => [new Date(s.started_at), end(s, now)] as [Date, Date]);
  const w = dayWindow(day, [...spans, [new Date(now), new Date(now)]]);
  const t0 = w.start.getTime();
  const pct = (ms: number) => ((ms - t0) / (w.end.getTime() - t0)) * 100;
  const blocks = sessions.flatMap((s, i) => {
    const a = Math.max(spans[i][0].getTime(), t0);
    const b = Math.min(spans[i][1].getTime(), w.end.getTime());
    return b > a ? [{ id: s.id, project_id: s.project_id, running: !s.ended_at, left: pct(a), width: Math.max(0.8, pct(b) - pct(a)) }] : [];
  });
  const nowLeft = pct(now);
  return { blocks, ticks: w.ticks.map((t) => ({ label: t.label, left: pct(t.at.getTime()) })), now: nowLeft >= 0 && nowLeft <= 100 ? nowLeft : null };
}

/**
 * Untracked stretches of at least `min` minutes between the given sessions, and since the last one when no timer
 * runs: what "Add time you didn't track" offers. Newest first, 3 at most.
 */
export function gaps(sessions: Session[], now = Date.now(), min = 15): { from: string; to: string }[] {
  const spans = sessions.map((s) => [Date.parse(s.started_at), end(s, now).getTime()]).sort((a, b) => a[0] - b[0]);
  const found: [number, number][] = [];
  let reach = spans.length ? spans[0][1] : 0;
  for (const [a, b] of spans.slice(1)) {
    if (a - reach >= min * 60_000) found.push([reach, a]);
    reach = Math.max(reach, b);
  }
  if (spans.length && !sessions.some((s) => !s.ended_at) && now - reach >= min * 60_000) found.push([reach, now]);
  return found.reverse().slice(0, 3).map(([a, b]) => ({ from: new Date(a).toISOString(), to: new Date(b).toISOString() }));
}
