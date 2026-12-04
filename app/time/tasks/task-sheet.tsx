"use client";

import { useRef, useState } from "react";
import { CalendarIcon, CheckIcon, ClockIcon, PlayIcon, Trash2Icon } from "lucide-react";
import { ProjectSelect } from "@/components/project-select";
import { MenuRow, Sheet } from "@/components/sheet";
import { compareTasks, type Repeat, type Task } from "@/lib/tasks";
import { dayLabel, quickDates } from "@/lib/time";
import { cn } from "@/lib/utils";
import type { Changes, List } from "./use-tasks";

const label = "text-sm font-medium";
const chip = "inline-flex h-10 items-center gap-1.5 rounded-full border px-3.5 text-sm";
const field = "h-11 rounded-xl border bg-background px-3 text-base";

/** A round tick: empty while open, filled purple when done. */
export function Tick({ done, label: name, onClick, className }: { done: boolean; label: string; onClick: () => void; className?: string }) {
  return (
    <button type="button" aria-label={done ? `“${name}” is done; tap to undo` : `Mark “${name}” done`} onClick={onClick}
      className={cn("grid size-10 shrink-0 place-items-center rounded-full", className)}>
      {done
        ? <span className="grid size-[22px] place-items-center rounded-full bg-primary text-primary-foreground"><CheckIcon className="size-3.5" strokeWidth={3} /></span>
        : <span className="size-[22px] rounded-full border-[1.75px] border-muted-foreground" />}
    </button>
  );
}

/**
 * Everything about one task in one sheet. Taps save at once (the tick, days, repeat, list, pick, steps); the title
 * and details save when you leave them or close the sheet. No Save button: Start timer and Done are the ways out.
 */
export function TaskSheet({ task, tasks, lists, picked, picksFull, canStart, today, onChange, onCreate, onPick, onStart, onDelete, onClose }: {
  task: Task;
  tasks: Task[];
  lists: List[];
  picked: boolean;
  picksFull: boolean;                                   // today already has 3 picks
  canStart: boolean;
  today: string;
  onChange: (task: Task, changes: Changes) => void;
  onCreate: (fields: Partial<Task> & { title: string }) => void;
  onPick: (on: boolean) => void;
  onStart: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(task.title);
  const [notes, setNotes] = useState(task.notes ?? "");
  const [step, setStep] = useState("");
  const dateInput = useRef<HTMLInputElement>(null);

  const saveText = () => {
    const c: Changes = {};
    if (title.trim() && title.trim() !== task.title) c.title = title.trim();
    if (notes !== (task.notes ?? "")) c.notes = notes;
    if (Object.keys(c).length) onChange(task, c);
  };
  const setDay = (day: string | null) => onChange(task, day ? { due_date: day } : { due_date: null, due_time: null });
  const setRepeat = (repeat: Repeat | null) => onChange(task, { repeat });
  const addStep = () => {
    if (!step.trim()) return;
    onCreate({ title: step.trim(), parent_id: task.id });
    setStep("");
  };

  const dates = quickDates(today);
  const custom = task.due_date !== null && !dates.some((d) => d.day === task.due_date);
  const steps = tasks.filter((t) => t.parent_id === task.id && t.status !== "dropped").sort(compareTasks("mine"));
  const done = task.status === "done";

  return (
    <Sheet label="Task" onClose={() => { saveText(); onClose(); }}>
      <div className="flex flex-col gap-4 px-3 pb-2">
        <div className="flex items-start gap-1">
          <Tick done={done} label={task.title} onClick={() => onChange(task, { status: done ? "open" : "done" })} className="-ml-2" />
          <textarea aria-label="Title" rows={1} value={title} onChange={(e) => setTitle(e.target.value)} onBlur={saveText}
            className={cn("mt-1 min-h-0 flex-1 resize-none bg-transparent text-xl leading-snug font-semibold outline-none [field-sizing:content]", done && "text-muted-foreground line-through")} />
        </div>
        {(task.committed_to || task.times_pushed > 0) && (
          <p className="-mt-3 text-sm text-muted-foreground">
            {[task.committed_to && `Promised to ${task.committed_to}`, task.times_pushed > 0 && `Moved ${task.times_pushed === 1 ? "once" : `${task.times_pushed} times`} so far`].filter(Boolean).join(" · ")}
          </p>
        )}

        <div className="flex flex-col gap-2">
          <span className={label}>When</span>
          <div className="flex flex-wrap gap-2">
            {dates.map((d) => (
              <button key={d.label} type="button" aria-pressed={task.due_date === d.day} onClick={() => setDay(task.due_date === d.day ? null : d.day)}
                className={cn(chip, task.due_date === d.day && "border-primary bg-accent font-medium")}>{d.label}</button>
            ))}
            <button type="button" aria-pressed={custom} onClick={() => { try { dateInput.current?.showPicker(); } catch { dateInput.current?.focus(); } }}
              className={cn(chip, custom && "border-primary bg-accent font-medium")}>
              <CalendarIcon className="size-4 text-muted-foreground" />{custom ? dayLabel(task.due_date!, today) : "Pick a date"}
            </button>
            <input ref={dateInput} type="date" aria-label="Date" tabIndex={-1} value={task.due_date ?? ""} onChange={(e) => setDay(e.target.value || null)}
              className="pointer-events-none absolute size-px opacity-0" />
          </div>
          {task.due_date && (
            <div className="flex items-center gap-2 text-sm">
              <ClockIcon className="size-4 text-muted-foreground" />
              <input type="time" aria-label="Time" value={task.due_time?.slice(0, 5) ?? ""} onChange={(e) => onChange(task, { due_time: e.target.value || null })}
                className="h-10 rounded-lg border bg-background px-2 text-base" />
              {!task.due_time && <span className="text-muted-foreground">optional</span>}
              <button type="button" onClick={() => setDay(null)} className="ml-auto text-muted-foreground underline underline-offset-4">No date</button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className={label}>Repeat</span>
            <select value={task.repeat?.unit ?? ""} onChange={(e) => setRepeat(e.target.value ? { every: task.repeat?.every ?? 1, unit: e.target.value as Repeat["unit"] } : null)} className={field}>
              <option value="">Doesn&apos;t repeat</option>
              <option value="day">{task.repeat?.every && task.repeat.every > 1 ? `Every ${task.repeat.every} days` : "Every day"}</option>
              <option value="week">{task.repeat?.every && task.repeat.every > 1 ? `Every ${task.repeat.every} weeks` : "Every week"}</option>
              <option value="month">{task.repeat?.every && task.repeat.every > 1 ? `Every ${task.repeat.every} months` : "Every month"}</option>
              <option value="year">{task.repeat?.every && task.repeat.every > 1 ? `Every ${task.repeat.every} years` : "Every year"}</option>
            </select>
          </label>
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className={label}>List</span>
            <ProjectSelect value={task.project_id} projects={lists.map((l) => ({ ...l, status: "active" }))} none="My Tasks"
              onChange={(id) => onChange(task, { project_id: id })} className={field} />
          </label>
        </div>

        {task.status === "open" && (
          <button type="button" role="switch" aria-checked={picked} disabled={!picked && picksFull} onClick={() => onPick(!picked)}
            className="-mx-1 flex min-h-12 items-center gap-3 rounded-xl px-1 text-left disabled:opacity-60">
            <span className={cn("text-xl leading-none", picked ? "text-brand" : "text-muted-foreground")} aria-hidden>★</span>
            <span className="flex-1">
              <span className="block">Pick for today</span>
              <span className="block text-sm text-muted-foreground">{!picked && picksFull ? "Today already has 3 picks" : "Up to 3; your debrief can set them too"}</span>
            </span>
            <span aria-hidden className={cn("relative h-6 w-10 shrink-0 rounded-full transition-colors", picked ? "bg-primary" : "bg-input")}>
              <span className={cn("absolute top-0.5 size-5 rounded-full bg-background shadow transition-[left]", picked ? "left-[18px]" : "left-0.5")} />
            </span>
          </button>
        )}

        {!task.parent_id && (
          <div className="flex flex-col">
            <span className={label}>Steps{steps.length > 0 && <span className="font-normal text-muted-foreground"> · {steps.filter((s) => s.status === "done").length} of {steps.length}</span>}</span>
            {steps.map((s) => (
              <div key={s.id} className="flex items-center gap-1">
                <Tick done={s.status === "done"} label={s.title} onClick={() => onChange(s, { status: s.status === "done" ? "open" : "done" })} className="-ml-2" />
                <span className={cn("min-w-0 flex-1 break-words", s.status === "done" && "text-muted-foreground line-through")}>{s.title}</span>
              </div>
            ))}
            <form className="mt-1 flex gap-2" onSubmit={(e) => { e.preventDefault(); addStep(); }}>
              <input aria-label="Add a step" placeholder="Add a step" value={step} onChange={(e) => setStep(e.target.value)} enterKeyHint="done"
                className="h-11 min-w-0 flex-1 rounded-xl bg-muted px-3 text-base outline-none placeholder:text-muted-foreground" />
              {step.trim() && <button type="submit" className="h-11 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground">Add</button>}
            </form>
          </div>
        )}

        <textarea aria-label="Details" placeholder="Add details" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={saveText}
          className="w-full resize-none rounded-xl bg-muted px-3 py-2.5 text-base outline-none [field-sizing:content] placeholder:text-muted-foreground" />

        {task.status === "open" && (
          <div className="flex gap-2">
            {canStart && (
              <button type="button" onClick={() => { saveText(); onStart(); }} className="flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-primary font-medium text-primary-foreground">
                <PlayIcon className="size-4 fill-current" />Start timer
              </button>
            )}
            <button type="button" onClick={() => { saveText(); onChange(task, { status: "done" }); onClose(); }}
              className="flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-muted font-medium">
              <CheckIcon className="size-4" />Done
            </button>
          </div>
        )}
        <div className="-mx-3 border-t pt-1">
          <MenuRow icon={Trash2Icon} label="Delete task" onClick={onDelete} />
        </div>
      </div>
    </Sheet>
  );
}
