// The weekly review (BUILD_PLAN Phase 4), built in code from the week's ledger: no model writes it (CLAUDE.md:
// reviews come from Claude Code; /review adds a written take as content.narrative). Describe, never grade: counts
// celebrate output, nothing is scored, no streaks.
import { opNameOnly } from "@/lib/dashboard";
import { needsDecision } from "@/lib/tasks";
import { addDays, daysBetween, formatDuration, localDay, shortDay, skipDaysOff, timeOfDay } from "@/lib/time";

export type WeekInput = {
  start: string;                                   // the review's first and last local day (Monday to Sunday)
  end: string;
  events: { occurred_on: string; type: string; text: string; project_id: string | null; item_id: string | null; meta: Record<string, unknown> | null }[];
  projects: { id: string; name: string; status: string }[];
  touched: Map<string, string>;                    // project id → last local day touched, up to the week's end
  time: [string, number][];                        // [project id or "", seconds] tracked in the week
  open: {
    id: string; title: string; kind: string; due_date: string | null; committed_to: string | null;
    times_pushed: number; decided_pushes: number; parent_id: string | null;
  }[];
  meetings: { starts_at: string; title: string; all_day: boolean }[];   // the two weeks after the review
  debriefDays: number;
  staleAfter: number;
  off: number[];                                   // disconnect days (0 = Sunday … 6)
};

export type Agenda = { day: string; items: { kind: "meeting" | "due" | "promise"; title: string; time?: string; who?: string }[] }[];

export type ReviewContent = {
  version: 1;
  headline: string;
  counts: { done: number; projects: number; wins: number; moved: number; decisions: number; ideas: number; seconds: number; debrief_days: number };
  done: { project: string; items: string[] }[];    // receipts by project, busiest first; "" = no project
  wins: string[];
  moved: { title: string; times: number }[];       // tasks moved this week, with how often they've moved in all
  quiet: { project: string; days: number }[];      // active projects untouched for longer than staleAfter
  decisions: { text: string; why: string; reopen_if: string }[];
  ideas: string[];
  time: { project: string; seconds: number }[];
  next: Agenda;                                    // meetings, dues and promises in the two weeks after
  picks: { id: string; title: string; why: string }[];   // suggested for the day of picksDay
  narrative?: { text: string; at: string; by: string };
  built_at?: string;                               // when storeWeek last built it (the tick rebuilds one built before the review time)
};

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** "14 done across 4 projects · 11h 20m tracked": what happened, never how well. */
export function headline(done: number, projects: number, seconds: number): string {
  const parts = [
    done ? `${done} done${projects > 1 ? ` across ${projects} projects` : ""}` : null,
    seconds >= 60 ? `${formatDuration(seconds)} tracked` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Nothing on the ledger this week.";
}

/** The 14 days after `end`: meetings by time, then promises and other dues; empty days left out. */
export function agenda(w: Pick<WeekInput, "end" | "open" | "meetings">, days = 14): Agenda {
  const out: Agenda = [];
  const tops = w.open.filter((t) => !t.parent_id);
  for (let i = 1; i <= days; i++) {
    const day = addDays(w.end, i);
    const items: Agenda[number]["items"] = [
      ...w.meetings.filter((m) => localDay(new Date(m.starts_at)) === day)
        .map((m) => ({ kind: "meeting" as const, title: m.title || "(No title)", ...(!m.all_day && { time: timeOfDay(m.starts_at) }) })),
      ...tops.filter((t) => t.due_date === day && t.kind === "commitment")
        .map((t) => ({ kind: "promise" as const, title: t.title, ...(t.committed_to && { who: t.committed_to }) })),
      ...tops.filter((t) => t.due_date === day && t.kind !== "commitment").map((t) => ({ kind: "due" as const, title: t.title })),
    ];
    if (items.length) out.push({ day, items });
  }
  return out;
}

/** The day a review's picks are for: the first after it that isn't a day off; once that has passed, the first from `today` on. */
export function picksDay(end: string, off: number[], today = ""): string {
  const next = addDays(end, 1);
  return skipDaysOff(next < today ? today : next, off);
}

/**
 * Three picks for picksDay: promises due in the week it starts (soonest first), then the rest of that week by date.
 * Goals are left out (a result, not a day's work), and so are tasks that need a decision: they get the decision card first.
 * Each due day comes with its date: a weekday alone could be last week's or tomorrow by the time the review is read.
 */
export function suggestPicks(w: Pick<WeekInput, "end" | "open" | "off">): ReviewContent["picks"] {
  const first = picksDay(w.end, w.off);
  const last = addDays(first, 6);
  const ready = w.open.filter((t) => t.kind !== "goal" && !t.parent_id && t.due_date && t.due_date >= first && t.due_date <= last && !needsDecision({ ...t, status: "open" }, first))
    .sort((a, b) => a.due_date!.localeCompare(b.due_date!));
  const promises = ready.filter((t) => t.kind === "commitment");
  const rest = ready.filter((t) => t.kind !== "commitment");
  return [...promises, ...rest].slice(0, 3).map((t) => ({
    id: t.id, title: t.title,
    why: t.kind === "commitment" ? `promise${t.committed_to ? ` to ${t.committed_to}` : ""} due ${shortDay(t.due_date!)}` : `due ${shortDay(t.due_date!)}`,
  }));
}

/**
 * A day's picks after "Make these Monday's 3": the review's, as the button says, then the ones already made for that
 * day (by talking or by a tap) in the places left. Only open tasks (`open`), three at most.
 */
export const mergePicks = (review: string[], made: string[], open: string[]) =>
  [...new Set([...review, ...made])].filter((id) => open.includes(id)).slice(0, 3);

export function buildReview(w: WeekInput): ReviewContent {
  const name = new Map(w.projects.map((p) => [p.id, p.name]));
  const project = (id: string | null) => (id ? name.get(id) ?? "" : "");
  const of = (type: string) => w.events.filter((e) => e.type === type && !opNameOnly(e.text));

  const byProject = new Map<string, string[]>();
  for (const e of of("done")) byProject.set(project(e.project_id), [...(byProject.get(project(e.project_id)) ?? []), e.text]);
  const done = [...byProject].map(([p, items]) => ({ project: p, items })).sort((a, b) => b.items.length - a.items.length || a.project.localeCompare(b.project));

  const pushes = new Map<string, { title: string; week: number }>();
  for (const e of of("pushed")) {
    const key = e.item_id ?? e.text;
    pushes.set(key, { title: e.text, week: (pushes.get(key)?.week ?? 0) + 1 });
  }
  const total = new Map(w.open.map((t) => [t.id, t.times_pushed]));
  const moved = [...pushes].map(([key, p]) => ({ title: p.title, times: Math.max(p.week, total.get(key) ?? 0) }))
    .sort((a, b) => b.times - a.times || a.title.localeCompare(b.title));

  const quiet = w.projects.filter((p) => p.status === "active" && w.touched.has(p.id))
    .map((p) => ({ project: p.name, days: daysBetween(w.touched.get(p.id)!, w.end) }))
    .filter((p) => p.days > w.staleAfter).sort((a, b) => b.days - a.days);

  const time = w.time.map(([id, seconds]) => ({ project: project(id || null) || "No project", seconds: Math.round(seconds) }));
  const seconds = time.reduce((s, t) => s + t.seconds, 0);
  const doneCount = of("done").length;
  const projects = done.filter((d) => d.project).length;

  return {
    version: 1,
    headline: headline(doneCount, projects, seconds),
    counts: {
      done: doneCount, projects, wins: of("win").length, moved: moved.length, decisions: of("decision").length,
      ideas: of("idea").length, seconds, debrief_days: w.debriefDays,
    },
    done,
    wins: of("win").map((e) => e.text),
    moved,
    quiet,
    decisions: of("decision").map((e) => ({ text: e.text, why: str(e.meta?.why), reopen_if: str(e.meta?.reopen_if) })),
    ideas: of("idea").map((e) => e.text),
    time,
    next: agenda(w),
    picks: suggestPicks(w),
  };
}

/** "Debriefed on 5 of 7 days": a count, never a streak. */
export const debriefLine = (days: number, of = 7) => (days ? `Debriefed on ${days} of ${of} days` : "");

/** A review as the debrief reads it when he talks it through (entry kind "review"): what's in it, picks with their ids. */
export function reviewText(c: ReviewContent, period: string): string {
  const list = (title: string, lines: string[]) => (lines.length ? [`${title}:`, ...lines.map((l) => `- ${l}`)] : []);
  return [
    `${period}: ${c.headline}`,
    ...list("Done", c.done.flatMap((g) => g.items.map((t) => `${t}${g.project ? ` (${g.project})` : ""}`))),
    ...list("Wins", c.wins),
    ...list("Moved", c.moved.map((m) => `${m.title} (moved ${m.times}×)`)),
    ...list("Gone quiet", c.quiet.map((q) => `${q.project}, ${q.days} days`)),
    ...list("Decided", c.decisions.map((d) => d.text)),
    ...list("Ideas", c.ideas),
    ...list("Coming up", c.next.flatMap((d) => d.items.map((x) => `${d.day}: ${x.title}${x.kind === "promise" ? " (promise)" : ""}`))),
    ...list("Suggested picks", c.picks.map((p) => `${p.title} [item_id ${p.id}] (${p.why})`)),
  ].join("\n");
}
