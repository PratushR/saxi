"use client";

import { useEffect, useMemo, useState } from "react";
import { PlayIcon, PlusIcon } from "lucide-react";
import { orderOf } from "@/lib/order";
import { clock, sections, type Task } from "@/lib/tasks";
import { dayStart, formatClock, formatDuration, localDay, timeOfDay } from "@/lib/time";
import { dayStrip, projectSlots, secondsPerDay, sessionSeconds, slotColor, type Session } from "@/lib/timer/session";
import { cn } from "@/lib/utils";
import { AddTimeSheet } from "./add-time-sheet";
import { SessionList } from "./session-list";
import { SessionSheet } from "./session-sheet";
import { TrackingLine, TrackingSheet, WitnessingRow } from "./tracking";
import { useSessions } from "./use-sessions";

// Debris drawn into the vortex: 34 motes, golden-angle starts, staggered so the funnel is full on first paint.
const MOTES = Array.from({ length: 34 }, (_, i) => ({
  angle: Math.round((i * 137.508) % 360),
  radius: 132 + ((i * 37) % 30),
  size: [5, 6, 7, 8, 11, 6][i % 6],
  duration: 4.2 + (i % 7) * 0.5,
  delay: -((i * 0.23) % 4.2),
  spin: [540, -720, 900, -1080][i % 4],
  shape: i % 4 === 0 ? "shard" : "tri",
}));

type StartOn = { task: Task; pick: boolean; project: string | null };

// The last picks in this tab: the Timer shows them at once instead of the panel below jumping when they arrive (his
// note, 2 Nov). Only ever set in the browser.
let lastStartOn: StartOn[] = [];

/**
 * Today's picks, then what's due today, 3 at most; null offline. Also run when the app opens (app-boot.tsx). With an
 * order, the next piece of its work comes first; its own row is a goal, nothing to start a timer on.
 */
export async function fetchStartOn(): Promise<StartOn[] | null> {
  const r = await fetch("/api/tasks", { cache: "no-store" });
  if (!r.ok) return null;
  const d = await r.json();
  const names = new Map<string, string>(d.lists.map((l: { id: string; name: string }) => [l.id, l.name]));
  const picks = new Set<string>(d.picks);
  const goal = d.order && orderOf(d.tasks as Task[]);
  return lastStartOn = sections(d.tasks, d.picks, localDay(), d.order).today.filter((task) => task.id !== goal?.id).slice(0, 3)
    .map((task) => ({ task, pick: picks.has(task.id), project: task.project_id ? names.get(task.project_id) ?? null : null }));
}

/** What the timer offers to start on while idle. `version` reloads it. */
function useStartOn(running: boolean, version: number) {
  const [rows, setRows] = useState<StartOn[]>(() => lastStartOn);
  useEffect(() => {
    if (running) return;
    let current = true;
    fetchStartOn()
      .then((next) => { if (current && next) setRows(next); })
      .catch(() => {});                                           // offline: Start alone still works
    return () => { current = false; };
  }, [running, version]);
  return rows;
}

/** Today as a strip: each session a block in its project's colour, the running one pulsing, and a line at now. */
function DayStrip({ sessions, slots }: { sessions: Session[]; slots: Map<string, number> }) {
  const strip = dayStrip(sessions, localDay());
  return (
    <div aria-hidden className="pt-2">
      <div className="relative h-6 rounded-lg bg-muted">
        {strip.blocks.map((b) => (
          <span key={b.id} className={cn("absolute inset-y-[3px] rounded-[4px]", b.running && "animate-pulse bg-live")}
            style={{ left: `${b.left}%`, width: `${b.width}%`, ...(!b.running && { background: slotColor(b.project_id ? slots.get(b.project_id) ?? 0 : 0) }) }} />
        ))}
        {strip.now !== null && <span className="absolute -inset-y-1 -ml-px w-0.5 rounded bg-foreground" style={{ left: `${strip.now}%` }} />}
      </div>
      <div className="relative mt-1 h-4 text-[11px] text-muted-foreground">
        {strip.ticks.map((t, i) => (
          <span key={t.label} className={cn("absolute", i === 0 ? "" : i === strip.ticks.length - 1 && t.left > 96 ? "-translate-x-full" : "-translate-x-1/2")}
            style={{ left: `${t.left}%` }}>{t.label}</span>
        ))}
      </div>
    </div>
  );
}

/**
 * One button in, a summarised log out. The running timer lives in the database, so any device can stop it.
 * Idle, it offers today's picks to start on; running, a ring fills once an hour. Below: today as a strip and a list.
 */
export function TimerScreen() {
  const today = localDay();
  const t = useSessions(dayStart(today).toISOString());
  const [closed, setClosed] = useState(0);                     // a closed sheet may have ticked a task off
  const startOn = useStartOn(!!t.running, closed);
  const [open, setOpen] = useState<{ id: string; mode: "stop" | "edit"; task: string | null } | null>(null);
  const [adding, setAdding] = useState(false);
  const [trackingOpen, setTrackingOpen] = useState(false);
  const witnessing = !t.running && t.tracking?.witnessing?.live ? t.tracking.witnessing : null;

  const [, tick] = useState(0);
  useEffect(() => {
    if (!t.running) return;
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [t.running]);

  const slots = useMemo(() => projectSlots(t.projects), [t.projects]);
  const all = t.running ? [t.running, ...t.sessions] : t.sessions;
  const todaySeconds = secondsPerDay(all, [today])[0];
  const elapsed = t.running ? sessionSeconds(t.running) : 0;
  const openSession = open && t.sessions.find((s) => s.id === open.id);

  const stop = async () => {
    const stopped = await t.stop();
    if (stopped) setOpen({ id: stopped.id, mode: "stop", task: stopped.item?.title ?? null });
  };

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-5 px-4 py-3">
      {t.error && (
        <button type="button" onClick={() => t.setError(null)} role="alert" className="rounded-lg bg-muted px-3 py-2 text-left text-sm">{t.error}</button>
      )}

      <section className="flex flex-col items-center gap-1">
        <div className="vortex-stage" data-running={!!t.running}>
          {!t.running && (
            <span className="vortex" aria-hidden>
              {MOTES.map((m, i) => (
                <i key={i} data-shape={m.shape} style={{
                  "--a": `${m.angle}deg`, "--r0": `calc(var(--rscale) * ${m.radius})`, "--s": `${m.size}px`,
                  "--dur": `${m.duration}s`, "--d": `${m.delay}s`, "--spin": `${m.spin}deg`,
                } as React.CSSProperties} />
              ))}
            </span>
          )}
          {t.running && <span aria-hidden className="hour-ring" style={{ "--p": (elapsed % 3600) / 36 } as React.CSSProperties} />}
          <button
            type="button"
            className="vortex-button"
            data-running={!!t.running}
            disabled={t.pending || t.loading}
            onClick={t.running ? stop : () => t.start()}
            aria-label={t.running ? "Stop tracking" : "Start tracking"}
          >
            <span className="relative z-10 flex flex-col items-center gap-1">
              {t.running ? (
                <>
                  <span className="text-4xl font-semibold tabular-nums">{formatClock(elapsed)}</span>
                  <span className="text-xs opacity-80">tap to stop</span>
                </>
              ) : (
                <>
                  <span className="text-sm font-semibold uppercase tracking-[0.11em]">{t.loading ? "…" : "Start"}</span>
                  {!t.loading && <span className="text-xs opacity-85">tap to begin</span>}
                </>
              )}
            </span>
          </button>
        </div>
        {t.running && (
          <p className="text-center">
            {t.running.item?.title && <span className="block font-medium">{t.running.item.title}</span>}
            <span className="text-sm text-muted-foreground">Started {timeOfDay(t.running.started_at)}</span>
          </p>
        )}
      </section>

      {!t.running && startOn.length > 0 && (
        <section className="flex flex-col">
          <div className="flex items-baseline justify-between pb-1">
            <h2 className="font-semibold">Start on</h2>
            <span className="text-xs text-muted-foreground">{startOn.some((r) => r.pick) ? "today's picks" : startOn.every((r) => r.task.due_date === today) && "due today"}</span>
          </div>
          {startOn.map(({ task, pick, project }) => {
            const meta = [!pick && task.due_date === today && "Today", project, (pick || task.due_date === today) && task.due_time && clock(task.due_time)].filter(Boolean).join(" · ");
            return (
              <button key={task.id} type="button" disabled={t.pending} onClick={() => void t.start(task.id)}
                aria-label={`Start the timer on “${task.title}”`}
                className="-mx-2 flex items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-muted disabled:opacity-60">
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-muted text-brand"><PlayIcon className="size-4 fill-current" /></span>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{task.title}</span>
                  <span className="truncate text-sm text-muted-foreground">
                    {pick && <span className="font-medium text-brand">★ Pick</span>}{pick && meta && " · "}{meta}
                  </span>
                </span>
              </button>
            );
          })}
        </section>
      )}

      <section className="flex flex-col">
        <div className="flex items-center gap-2">
          <h2 className="font-semibold">Today</h2>
          <span className="text-sm text-muted-foreground tabular-nums">{todaySeconds > 0 ? formatDuration(todaySeconds) : ""}</span>
          <button type="button" aria-label="Add time you didn't track" title="Add time you didn't track" onClick={() => setAdding(true)}
            className="ml-auto grid size-9 place-items-center rounded-full bg-muted text-brand hover:bg-accent">
            <PlusIcon className="size-5" />
          </button>
        </div>
        {all.length > 0 && <DayStrip sessions={all} slots={slots} />}
        {t.running && (
          <div className="flex items-start gap-3 py-2.5">
            <span aria-hidden className="mt-1.5 size-2.5 shrink-0 animate-pulse rounded-full bg-live ring-4 ring-live/30" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{t.running.item?.title ?? "Running"}</span>
              <span className="text-sm text-muted-foreground">Running since {timeOfDay(t.running.started_at)}</span>
            </span>
            <span className="shrink-0 text-sm tabular-nums">{formatDuration(elapsed)}</span>
          </div>
        )}
        {witnessing && <WitnessingRow w={witnessing} />}
        {!t.loading && all.length === 0 && !witnessing ? (
          <p className="pt-2 text-muted-foreground">Nothing here yet. Tap Start when you begin working.</p>
        ) : (
          <SessionList sessions={t.sessions} projects={t.projects} slots={slots} busy={t.busy}
            onOpen={(s) => setOpen({ id: s.id, mode: "edit", task: null })} />
        )}
        {t.tracking && t.loadedAt && <TrackingLine tracking={t.tracking} now={t.loadedAt} onOpen={() => setTrackingOpen(true)} />}
      </section>

      {open && openSession && (
        <SessionSheet
          key={open.id}
          session={openSession}
          mode={open.mode}
          task={open.task}
          projects={t.projects}
          busy={t.busy.has(open.id)}
          onChange={(c) => void t.update(openSession, c)}
          onClose={() => { setOpen(null); setClosed((n) => n + 1); }}
          onTickTask={(done) => openSession.item_id && void t.tickTask(openSession.item_id, done)}
          onDelete={() => { void t.remove(openSession); setOpen(null); }}
          onSummariseAgain={() => void t.summariseAgain(openSession)}
          onAddProject={(name) => void t.addProject(openSession, name)}
        />
      )}
      {adding && <AddTimeSheet sessions={all} onAdd={t.create} onClose={() => setAdding(false)} />}
      {trackingOpen && t.tracking && t.loadedAt && (
        <TrackingSheet tracking={t.tracking} now={t.loadedAt} onAction={(a) => void t.track(a)} onClose={() => setTrackingOpen(false)} />
      )}
    </main>
  );
}
