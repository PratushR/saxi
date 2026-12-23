"use client";

import { useEffect, useRef, useState } from "react";
import { CalendarIcon, CheckIcon, ListTreeIcon, LoaderCircleIcon, SunIcon, Trash2Icon } from "lucide-react";
import { Sheet } from "@/components/sheet";
import type { Task } from "@/lib/tasks";
import { dayLabel, quickDates } from "@/lib/time";
import { cn } from "@/lib/utils";
import type { Changes } from "./use-tasks";

const big = "flex h-14 items-center gap-3 rounded-2xl bg-muted px-4 text-left font-medium [&_svg]:size-5 [&_svg]:text-brand";
const chip = "inline-flex h-10 items-center gap-1.5 rounded-full border px-3.5 text-sm";

/** The card just ticked or dropped, for its Undo. */
type Gone = { text: string; undo: () => void };

/**
 * Needs a decision: tasks whose day has passed, one at a time, with five ways out: it's done (first and widest: many
 * of these are), do it today, move it, break it into first steps (Gemini suggests them), or drop it. Done and Drop
 * leave an Undo; the last card hands it to the screen. "Not now" leaves the rest for later. Never red.
 * "Move all to Anytime" (Upgrades B4) takes the dates off the whole pile at once, with one Undo.
 */
export function DecideSheet({ queue, names, today, onChange, onAddSteps, onBreakdown, onClose }: {
  queue: Task[];                                          // as it was when the sheet opened
  names: Map<string, string>;
  today: string;
  onChange: (task: Task, changes: Changes) => void;
  onAddSteps: (task: Task, steps: string[]) => void;      // adds them as subtasks and moves the task to today
  onBreakdown: (task: Task) => Promise<string[]>;
  onClose: (allDecided: boolean, gone?: Gone | null) => void;
}) {
  const [i, setI] = useState(0);
  const [mode, setMode] = useState<"card" | "move" | "steps">("card");
  const [steps, setSteps] = useState<{ text: string; on: boolean }[] | null>(null);
  const [stepsError, setStepsError] = useState<string | null>(null);
  const [own, setOwn] = useState("");
  const [gone, setGone] = useState<Gone | null>(null);
  const [cleared, setCleared] = useState<Task[] | null>(null);   // the pile just moved to Anytime, for Undo
  const dateInput = useRef<HTMLInputElement>(null);
  const card = useRef({ i: 0, since: -Infinity });        // the card on show, and when it took the last one's place
  useEffect(() => { if (i) card.current = { i, since: performance.now() }; }, [i]);
  const task = queue[i];

  const next = (last: Gone | null = null) => {
    setGone(last);
    setMode("card");
    setSteps(null);
    setStepsError(null);
    setOwn("");
    if (i + 1 >= queue.length) onClose(true, last);
    else setI(i + 1);
  };
  const finish = (how: "Done" | "Dropped") => {
    onChange(task, { status: how === "Done" ? "done" : "dropped" });
    next({ text: `${how} “${task.title}”`, undo: () => onChange(task, { status: how === "Done" ? "open" : "restore" }) });
  };
  // A way out that keeps the task open marks it as decided on, so a task moved from here doesn't come straight back.
  const move = (day: string) => { onChange(task, { due_date: day, decided: true }); next(); };
  const breakDown = () => {
    setMode("steps");
    const here = () => card.current.i === i;              // steps that come back late aren't for the next card
    onBreakdown(task)
      .then((s) => { if (here()) setSteps(s.map((text) => ({ text, on: true }))); })
      .catch(() => { if (here()) { setSteps([]); setStepsError("No steps came back. Type your own below."); } });
  };
  const keep = [...(steps ?? []).filter((s) => s.on).map((s) => s.text), ...(own.trim() ? [own.trim()] : [])];

  const clearAll = () => {
    const rest = queue.slice(i);
    for (const t of rest) onChange(t, { due_date: null, decided: true });
    setGone(null);
    setCleared(rest);
  };

  if (cleared) {
    return (
      <Sheet label="Needs a decision" onClose={() => onClose(true)}>
        <div className="flex flex-col gap-3 px-3 pb-2">
          <h2 className="text-lg font-semibold tracking-tight">Moved {cleared.length} to Anytime</h2>
          <p className="text-sm text-muted-foreground">No dates on them now, so nothing to decide. They wait in Anytime until you pick one.</p>
          <div className="flex gap-2">
            <button type="button" onClick={() => { for (const t of cleared) onChange(t, { due_date: t.due_date }); setCleared(null); }}
              className="h-12 flex-1 rounded-2xl bg-muted font-medium">Undo</button>
            <button type="button" onClick={() => onClose(true)} className="h-12 flex-1 rounded-2xl bg-primary font-medium text-primary-foreground">Done</button>
          </div>
        </div>
      </Sheet>
    );
  }
  if (!task) return null;
  const when = task.due_date ? `planned for ${dayLabel(task.due_date, today)}` : "";
  const meta = [task.times_pushed >= 2 ? `Moved ${task.times_pushed} times, ${when}` : when && when[0].toUpperCase() + when.slice(1),
    task.project_id && names.get(task.project_id)].filter(Boolean).join(" · ");

  return (
    <Sheet label="Needs a decision" onClose={() => onClose(false)}>
      <div className="flex flex-col gap-3 px-3 pb-2">
        <div className="flex items-baseline gap-2">
          <h2 className="text-lg font-semibold tracking-tight">Needs a decision</h2>
          <span className="text-sm text-muted-foreground tabular-nums">{i + 1} of {queue.length}</span>
        </div>
        {gone && (
          <p role="status" className="-mt-1 text-sm text-muted-foreground">
            {gone.text} · <button type="button" className="font-medium text-foreground underline" onClick={() => { gone.undo(); setGone(null); }}>Undo</button>
          </p>
        )}
        <div className="rounded-2xl border p-4">
          <p aria-live="polite" className="text-lg leading-snug font-semibold break-words">{task.title}</p>
          {meta && <p className="mt-1 text-sm text-muted-foreground">{meta}</p>}
        </div>

        {mode === "card" && (
          // Nobody has read a card within 0.4 s: such a tap is the second half of a double tap on the one before.
          <div className="grid grid-cols-2 gap-2" onClickCapture={(e) => { if (performance.now() - card.current.since < 400) e.stopPropagation(); }}>
            <button type="button" className={cn(big, "col-span-2")} onClick={() => finish("Done")}><CheckIcon />Done</button>
            <button type="button" className={big} onClick={() => move(today)}><SunIcon />Do today</button>
            <button type="button" className={big} onClick={() => setMode("move")}><CalendarIcon />Move…</button>
            <button type="button" className={big} onClick={breakDown}><ListTreeIcon />Break down</button>
            <button type="button" className={big} onClick={() => finish("Dropped")}><Trash2Icon />Drop</button>
            {/* The last card keeps the empty row, or Done would slide to where Do today was. */}
            {queue.length >= 2 && (
              <button type="button" onClick={clearAll} className={cn("col-span-2 py-1.5 text-sm font-medium text-brand", queue.length - i < 2 && "invisible")}>
                Move all {queue.length - i} to Anytime
              </button>
            )}
          </div>
        )}

        {mode === "move" && (
          <div className="flex flex-wrap gap-2">
            {quickDates(today).filter((d) => d.day !== today).map((d) => (
              <button key={d.label} type="button" className={chip} onClick={() => move(d.day)}>{d.label}</button>
            ))}
            <button type="button" className={chip} onClick={() => { try { dateInput.current?.showPicker(); } catch { dateInput.current?.focus(); } }}>
              <CalendarIcon className="size-4 text-muted-foreground" />Pick a date
            </button>
            <input ref={dateInput} type="date" aria-label="Date" tabIndex={-1} min={today} onChange={(e) => e.target.value && move(e.target.value)}
              className="pointer-events-none absolute size-px opacity-0" />
          </div>
        )}

        {mode === "steps" && (
          <div className="flex flex-col gap-2">
            {steps === null ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircleIcon className="size-4 animate-spin" />Thinking of first steps…</p>
            ) : (
              <>
                {steps.length > 0 && <p className="text-sm text-muted-foreground">First steps. Untick any you don&apos;t want.</p>}
                {steps.map((s, k) => (
                  <button key={k} type="button" role="checkbox" aria-checked={s.on} onClick={() => setSteps(steps.map((x, j) => (j === k ? { ...x, on: !x.on } : x)))}
                    className="flex items-start gap-3 rounded-xl py-1.5 text-left">
                    <span className={cn("mt-0.5 grid size-5 shrink-0 place-items-center rounded-md border-[1.75px]", s.on ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground")}>
                      {s.on && <CheckIcon className="size-3.5" strokeWidth={3} />}
                    </span>
                    <span className="break-words">{s.text}</span>
                  </button>
                ))}
                {stepsError && <p className="text-sm text-muted-foreground">{stepsError}</p>}
                <input aria-label="Your own step" placeholder="Or your own step" value={own} onChange={(e) => setOwn(e.target.value)}
                  className="h-11 rounded-xl bg-muted px-3 text-base outline-none placeholder:text-muted-foreground" />
                <button type="button" disabled={keep.length === 0} onClick={() => { onAddSteps(task, keep); next(); }}
                  className="h-12 rounded-2xl bg-primary font-medium text-primary-foreground disabled:opacity-50">
                  Add {keep.length === 1 ? "1 step" : `${keep.length} steps`} · do it today
                </button>
              </>
            )}
          </div>
        )}

        <button type="button" onClick={() => (mode === "card" ? onClose(false) : setMode("card"))} className="py-2 text-center text-sm text-muted-foreground">
          {mode === "card" ? "Not now" : "Back"}
        </button>
      </div>
    </Sheet>
  );
}
