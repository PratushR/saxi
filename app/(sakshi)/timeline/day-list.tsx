import Link from "next/link";
import { TimerIcon } from "lucide-react";
import { dayLabel, formatDuration, timeOfDay } from "@/lib/time";

export type LedgerEvent = {
  id: string; occurred_on: string; type: string; text: string; source: string;
  meta: Record<string, unknown> | null; project_id: string | null;
};
export type DayEntry = { id: string; entry_day: string; summary: string | null };
export type Day = { day: string; events: LedgerEvent[]; entries: DayEntry[]; tracked: [string, number][] };

export const LABEL: Record<string, string> = {
  done: "Done", progress: "Progress", created: "New", pushed: "Moved", blocked: "Blocked", unblocked: "Unblocked",
  dropped: "Dropped", decision: "Decided", win: "Win", idea: "Idea", note: "Note", meeting: "Meeting",
};

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Groups events, debrief summaries and tracked time by local day, newest day first. */
export function byDay(events: LedgerEvent[], entries: DayEntry[], tracked: Map<string, [string, number][]> = new Map()): Day[] {
  const days = new Map<string, Day>();
  const at = (d: string) => days.get(d) ?? days.set(d, { day: d, events: [], entries: [], tracked: [] }).get(d)!;
  for (const e of events) at(e.occurred_on).events.push(e);
  for (const e of entries) at(e.entry_day).entries.push(e);
  for (const [d, t] of tracked) if (t.length) at(d).tracked = t;
  return [...days.values()].sort((a, b) => b.day.localeCompare(a.day));
}

/** One ledger line: what kind, the words, and what makes it make sense later (where a push went, a decision's why). */
function EventLine({ e, today, project }: { e: LedgerEvent; today: string; project?: string }) {
  const m = e.meta ?? {};
  return (
    <li className="flex gap-2 text-sm">
      <span className="w-16 shrink-0 text-muted-foreground">{LABEL[e.type] ?? e.type}</span>
      <span className="min-w-0 break-words">
        {e.type === "meeting" && str(m.start) && <span className="text-muted-foreground tabular-nums">{timeOfDay(str(m.start))} </span>}
        {e.text}
        {e.type === "pushed" && str(m.to) && <span className="text-muted-foreground"> → {dayLabel(str(m.to), today)}</span>}
        {e.type === "decision" && str(m.why) && <span className="text-muted-foreground"> · because {str(m.why)}</span>}
        {e.type === "decision" && str(m.reopen_if) && <span className="text-muted-foreground"> · reopen if {str(m.reopen_if)}</span>}
        {project && <span className="text-muted-foreground"> · {project}</span>}
      </span>
    </li>
  );
}

/** The days, each with time tracked (by project), the debrief summary (tap for transcript and audio) and its ledger lines. */
export function DayList({ days, today, projectName, showProject = true }: {
  days: Day[]; today: string; projectName: Map<string, string>; showProject?: boolean;
}) {
  return days.map(({ day, events, entries, tracked }) => (
    <section key={day} id={`d-${day}`} className="flex flex-col gap-2 pt-5">
      <h2 className="text-sm font-medium text-muted-foreground">{dayLabel(day, today)}{dayLabel(day, today).length < 10 && ` · ${day}`}</h2>
      {tracked.length > 0 && (
        <Link href={`/timeline?day=${day}`} className="flex items-start gap-2 text-sm text-muted-foreground">
          <TimerIcon className="mt-0.5 size-4 shrink-0" />
          <span>
            <span className="text-foreground">{formatDuration(tracked.reduce((sum, [, s]) => sum + s, 0))} tracked</span>
            {showProject && tracked.slice(0, 3).map(([id, s]) => ` · ${projectName.get(id) ?? "No project"} ${formatDuration(s)}`).join("")}
          </span>
        </Link>
      )}
      {entries.map((e) => (
        <Link key={e.id} href={`/entries/${e.id}`} className="rounded-lg bg-muted px-3 py-2 text-sm">
          {e.summary || "Debrief"} <span className="text-muted-foreground">→</span>
        </Link>
      ))}
      {events.length > 0 && (
        <ul className="flex flex-col gap-1">
          {events.map((e) => (
            <EventLine key={e.id} e={e} today={today} project={showProject && e.project_id ? projectName.get(e.project_id) : undefined} />
          ))}
        </ul>
      )}
    </section>
  ));
}
