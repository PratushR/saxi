// Builds the answer step's user message: NOW, the calendar, everything Sakshi may look up, then the transcript.
// Pure, so evals and the pipeline build identical prompts. Totals are added up here, never by the model.
import { briefBlock } from "@/lib/brief";
import { addDays, calendarBlock, clock12, daysBetween, formatDuration, localDay, nowLine, weekday, weekdayThe, weekStart } from "@/lib/time";

export type AnswerData = {
  now: Date;
  tasks: { title: string; list: string; due: string; time: string; starred: boolean; kind: string; committed_to: string; times_pushed: number }[];
  picks: { day: string; title: string }[];                        // today's and the next 14 days', in rank order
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

const clockSpan = (m: AnswerData["meetings"][number]) => (m.all_day ? "all day" : `${clock12(m.start)} to ${clock12(m.end)}`);

/**
 * The CALENDAR, with what each day from today on holds written on that day's own line: the tasks picked to work on
 * that day (the weekly review picks days ahead), the open tasks due that day, and its meetings. The model
 * resolves "tomorrow" or "Friday" in this list anyway, so the answer to a question about a day sits where it lands.
 * With the picks, the tasks and the meetings in lists of their own, a small model read today's "none set" as
 * tomorrow's, took Monday's meetings for a Sunday's, and missed tasks due on the day asked about; which of these it
 * did changed with the projects' names (evals, 2026-12-04).
 * Each part of a line names its own day ("tasks due on Friday the 16th: …"): a part that only said "tasks due: …" was
 * taken for the day above or below, or for the same weekday a week later, once the list of tasks grew by two.
 */
export function agenda(d: AnswerData, today: string): string {
  return calendarBlock(today).split("\n").map((line) => {
    const day = line.slice(0, 10);
    if (day < today) return line;
    // A picked task that is also due that day is named once, with the picks: named twice, it was read out twice.
    const dueToday = new Set(d.tasks.filter((t) => t.due === day).map((t) => t.title));
    const picked = new Set(d.picks.filter((p) => p.day === day).map((p) => p.title));
    const picks = [...picked].map((title) => `${title}${dueToday.has(title) ? " (due that day)" : ""}`);
    const due = d.tasks.filter((t) => t.due === day && !picked.has(t.title))
      .map((t) => `${t.title}${t.time ? ` at ${clock12(t.time)}` : ""}${t.committed_to ? ` (promised to ${t.committed_to})` : ""}`);
    const meetings = (d.meetings ?? []).filter((m) => m.day === day).map((m) => `${clockSpan(m)} ${m.title || "(no title)"}`);
    const on = weekdayThe(day);
    const has = [
      picks.length && `tasks picked for ${on}: ${picks.join("; ")}`,
      due.length && `tasks due on ${on}: ${due.join("; ")}`,
      meetings.length && `meetings on ${on}: ${meetings.join("; ")}`,
    ].filter(Boolean);
    // An empty day says "nothing on <weekday> the <date>": with its own day in the words, they can't pass for the next
    // line's. Tried first: a bare date (a free tomorrow got "" for an answer), "free day" (today's mark was read as
    // tomorrow's, 20 runs of 20 under one project name), a prompt rule to "say nothing is set" (the model then
    // said it of days that had picks), and "nothing on this Friday" (said of the Friday a week further on, it was
    // taken for the coming one).
    return `${line}: ${has.join(" · ") || `nothing on ${on}`}`;
  }).join("\n");
}

export function buildAnswerMessage(d: AnswerData, transcript: string): string {
  const today = localDay(d.now);
  const tasks = d.tasks.map((t) => compact({
    // The weekday beside the date: "what's due on Friday?" is then a match, not a sum (evals, 2026-12-04).
    title: t.title, list: t.list, due: t.due && `${t.due} ${weekday(t.due).slice(0, 3)}`, time: t.time && clock12(t.time), starred: t.starred,
    kind: t.kind === "task" ? "" : t.kind, promised_to: t.committed_to, times_moved: t.times_pushed,
  }));
  const past = d.tasks.filter((t) => t.due && t.due < today);
  const notes = d.notes.map((n) => compact({ title: n.title, topic: n.topic, edited: n.edited, archived: n.archived, text: n.text }));
  const topics = d.topics.filter((t) => t.summary.trim()).map((t) => compact({ name: t.name, kind: t.kind === "thread" ? "thread" : "", notes: t.notes, summary: t.summary }));
  return [
    nowLine(d.now),
    "CALENDAR (resolve every relative date against this list; from today on, a day's line also says what is on it: the tasks they picked to work on that day, the tasks due, the meetings):",
    agenda(d, today),
    `OPEN TASKS (${tasks.length}): ${JSON.stringify(tasks)}`,
    // Which date has passed is a comparison, so it is made here: asked "is anything past its date?", a small model
    // said no with a task two days late in the list above (evals, 2026-12-04).
    `OPEN TASKS PAST THEIR DATE (${past.length}): ${past.map((t) => `${t.title} (was due ${t.due} ${weekday(t.due).slice(0, 3)})`).join("; ") || "none"}`,
    "TIMELINE, LAST 30 DAYS (newest first):",
    d.events.map((e) => `${e.day} ${e.type}: ${e.text}${e.project ? ` · ${e.project}` : ""}`).join("\n") || "(nothing yet)",
    "DEBRIEF SUMMARIES:",
    d.summaries.map((s) => `${s.day}: ${s.summary}`).join("\n") || "(none yet)",
    "TRACKED TIME TOTALS (already added up):",
    timeTotals(d.time, today).join("\n"),
    "TRACKED TIME PER DAY:",
    timePerDay(d.time).join("\n") || "(none tracked)",
    "MEETINGS FROM THEIR CALENDAR, TODAY AND THE NEXT 14 DAYS:",
    (d.meetings ?? []).map((m) => {
      const when = { 0: " (today)", 1: " (tomorrow)" }[daysBetween(today, m.day)] ?? "";   // as in the CALENDAR, so Monday isn't read as tomorrow
      return `${m.day} ${weekday(m.day).slice(0, 3)}${when} ${clockSpan(m)}: ${m.title || "(no title)"}${m.location ? ` (${m.location})` : ""}`;
    }).join("\n") || "(none, or their calendar isn't connected)",
    `TOPIC SUMMARIES (written by their librarian from their notes): ${JSON.stringify(topics)}`,
    `NOTES (newest edit first): ${JSON.stringify(notes)}`,
    briefBlock(d.brief),
    `TRANSCRIPT:\n"""\n${transcript.trim()}\n"""`,
  ].join("\n");
}
