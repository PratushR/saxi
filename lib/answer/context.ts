// Builds the answer step's user message: NOW, the calendar, everything Sakshi may look up, then the transcript.
// Pure, so evals and the pipeline build identical prompts. Totals are added up here, never by the model.
import { briefBlock } from "@/lib/brief";
import { addDays, calendarBlock, daysBetween, formatDuration, localDay, nowLine, weekday, weekStart } from "@/lib/time";

export type AnswerData = {
  now: Date;
  tasks: { title: string; list: string; due: string; time: string; starred: boolean; kind: string; committed_to: string; times_pushed: number }[];
  picks: { day: string; title: string }[];                        // today's and tomorrow's, in rank order
  events: { day: string; type: string; text: string; project: string }[];
  summaries: { day: string; summary: string }[];
  time: { day: string; project: string; seconds: number }[];      // tracked per local day and project
  notes: { title: string; topic: string; text: string; archived: boolean; edited: string }[];   // Markdown; "- [x]" = done
  topics: { name: string; kind: "topic" | "thread"; summary: string; notes: number }[];        // the librarian's summaries
  meetings: { day: string; start: string; end: string; title: string; all_day: boolean; location: string }[];   // today + 14 days, "HH:MM" local
  brief?: string;                                                 // Saxi's brief (settings.brief)
};

const duration = (seconds: number) => (seconds >= 60 ? formatDuration(seconds) : "none");
/** Drops empty fields, so a task line carries only what's set. */
const compact = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== "" && v !== false && v !== 0));

/** Tracked time per project (and overall) for today, this week from Monday, last week and the last 30 days. */
export function timeTotals(time: AnswerData["time"], today: string): string[] {
  const monday = weekStart(today);
  const windows: [string, (day: string) => boolean][] = [
    ["today", (d) => d === today],
    ["this week", (d) => d >= monday && d <= today],
    ["last week", (d) => d >= addDays(monday, -7) && d < monday],
    ["last 30 days", (d) => d <= today && daysBetween(d, today) < 30],
  ];
  return ["All projects", ...new Set(time.map((t) => t.project))].map((p) => {
    const rows = p === "All projects" ? time : time.filter((t) => t.project === p);
    const sums = windows.map(([label, keep]) => `${label} ${duration(rows.filter((r) => keep(r.day)).reduce((s, r) => s + r.seconds, 0))}`);
    return `${p}: ${sums.join(" · ")}`;
  });
}

function timePerDay(time: AnswerData["time"]): string[] {
  const days = [...new Set(time.map((t) => t.day))].sort().reverse();
  return days.map((day) => {
    const rows = time.filter((t) => t.day === day).sort((a, b) => b.seconds - a.seconds);
    const total = rows.reduce((s, r) => s + r.seconds, 0);
    return `${day} ${weekday(day).slice(0, 3)}: ${duration(total)} (${rows.map((r) => `${r.project} ${duration(r.seconds)}`).join(", ")})`;
  });
}

export function buildAnswerMessage(d: AnswerData, transcript: string): string {
  const today = localDay(d.now);
  const picks = [today, addDays(today, 1)].map((day, i) => {
    const titles = d.picks.filter((p) => p.day === day).map((p, n) => `${n + 1}. ${p.title}`);
    return `${i ? "tomorrow" : "today"} (${day}): ${titles.join("; ") || "none set"}`;
  });
  const tasks = d.tasks.map((t) => compact({
    title: t.title, list: t.list, due: t.due, time: t.time, starred: t.starred,
    kind: t.kind === "task" ? "" : t.kind, promised_to: t.committed_to, times_moved: t.times_pushed,
  }));
  const notes = d.notes.map((n) => compact({ title: n.title, topic: n.topic, edited: n.edited, archived: n.archived, text: n.text }));
  const topics = d.topics.filter((t) => t.summary.trim()).map((t) => compact({ name: t.name, kind: t.kind === "thread" ? "thread" : "", notes: t.notes, summary: t.summary }));
  return [
    nowLine(d.now),
    "CALENDAR (resolve every relative date against this list):",
    calendarBlock(today),
    `OPEN TASKS (${tasks.length}): ${JSON.stringify(tasks)}`,
    `FOCUS PICKS: ${picks.join(" · ")}`,
    "TIMELINE, LAST 30 DAYS (newest first):",
    d.events.map((e) => `${e.day} ${e.type}: ${e.text}${e.project ? ` · ${e.project}` : ""}`).join("\n") || "(nothing yet)",
    "DEBRIEF SUMMARIES:",
    d.summaries.map((s) => `${s.day}: ${s.summary}`).join("\n") || "(none yet)",
    "TRACKED TIME TOTALS (already added up):",
    timeTotals(d.time, today).join("\n"),
    "TRACKED TIME PER DAY:",
    timePerDay(d.time).join("\n") || "(none tracked)",
    "MEETINGS FROM HIS CALENDAR, TODAY AND THE NEXT 14 DAYS:",
    (d.meetings ?? []).map((m) => {
      const when = { 0: " (today)", 1: " (tomorrow)" }[daysBetween(today, m.day)] ?? "";   // as in the CALENDAR, so Monday isn't read as tomorrow
      return `${m.day} ${weekday(m.day).slice(0, 3)}${when} ${m.all_day ? "all day" : `${m.start}-${m.end}`}: ${m.title || "(no title)"}${m.location ? ` (${m.location})` : ""}`;
    }).join("\n") || "(none, or his calendar isn't connected)",
    `TOPIC SUMMARIES (written by his librarian from his notes): ${JSON.stringify(topics)}`,
    `NOTES (newest edit first): ${JSON.stringify(notes)}`,
    briefBlock(d.brief),
    `TRANSCRIPT:\n"""\n${transcript.trim()}\n"""`,
  ].join("\n");
}
