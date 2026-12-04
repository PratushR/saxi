"use client";

import { dayLabel, formatDuration, localDay, timeOfDay } from "@/lib/time";
import { sessionSeconds, slotColor, type ProjectRef, type Session } from "@/lib/timer/session";
import { cn } from "@/lib/utils";

/**
 * Sessions, newest first: one quiet row each (a dot in the project's colour, the title, project and times, the length;
 * "witnessed" when Saxi filed it from the PC). Tap for its sheet.
 */
export function SessionList({ sessions, projects, slots, busy, onOpen }: {
  sessions: Session[];
  projects: ProjectRef[];
  slots: Map<string, number>;
  busy: Set<string>;
  onOpen: (s: Session) => void;
}) {
  const names = new Map(projects.map((p) => [p.id, p.name]));
  const today = localDay();

  return (
    <ul className="flex flex-col">
      {sessions.map((s) => {
        const summarising = s.ai_status === "pending" && busy.has(s.id);
        const day = localDay(new Date(s.started_at));
        const when = `${day === today ? "" : `${dayLabel(day, today)} · `}${timeOfDay(s.started_at)}${s.ended_at ? ` – ${timeOfDay(s.ended_at)}` : ""}`;
        const where = s.project_id ? names.get(s.project_id) : s.project_suggestion ? `New project? ${s.project_suggestion}` : null;
        return (
          <li key={s.id}>
            <button type="button" onClick={() => onOpen(s)} className="-mx-2 flex w-[calc(100%+1rem)] items-start gap-3 rounded-xl px-2 py-2.5 text-left hover:bg-muted">
              <span aria-hidden className="mt-1.5 size-2.5 shrink-0 rounded-full" style={{ background: slotColor(s.project_id ? slots.get(s.project_id) ?? 0 : 0) }} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className={cn("truncate", !s.title && !summarising && "text-muted-foreground")}>
                  {summarising ? "Summarising…" : s.title ?? (s.description ? s.description.split("\n")[0] : "No words yet")}
                </span>
                <span className="truncate text-sm text-muted-foreground">
                  {[where, when, s.auto && "witnessed", s.ai_status === "failed" && !s.auto && "summary didn't go through"].filter(Boolean).join(" · ")}
                </span>
              </span>
              <span className="shrink-0 pt-px text-sm tabular-nums">{formatDuration(sessionSeconds(s))}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
