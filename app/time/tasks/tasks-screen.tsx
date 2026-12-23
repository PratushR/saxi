"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowDownUpIcon, ArrowUpIcon, CalendarIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, CircleCheckIcon, EllipsisIcon,
  EyeOffIcon, GripVerticalIcon, InboxIcon, LayersIcon, ListIcon, LoaderCircleIcon, MicIcon, PencilIcon, PlusIcon, SignpostIcon, SquareIcon,
} from "lucide-react";
import { useDictation } from "@/components/dictate-button";
import { MindfulLine } from "@/components/mindful";
import { MenuRow, Sheet, SheetTitle } from "@/components/sheet";
import { ABOVE_NAV, useKeyboardInset } from "@/components/use-keyboard";
import { clock, doneTasks, dueLabel, openTree, repeatLabel, sections, steps, type Sort, type Task } from "@/lib/tasks";
import { formatClock, localDay, timeOfDay } from "@/lib/time";
import { cn } from "@/lib/utils";
import { DecideSheet } from "./decide-sheet";
import { FeedbackLine } from "./feedback-line";
import { TodayMeetings, TodayNotices, useToday, WeekLine, GoalsLine } from "./today-extras";
import { Tick, TaskSheet } from "./task-sheet";
import { useTasks } from "./use-tasks";
import { ToBody } from "@/components/to-body";

type View = "all" | "mine" | string;           // all tasks by when, My Tasks (no project), or one project's list
const LAST_VIEW = "sakshi-tasks-view";          // what you had open, for next time (this phone only)
const ANYTIME_SHOWN = 5;
const OFTEN = { day: "daily", week: "weekly", month: "monthly", year: "yearly" } as const;

/** Drag a block by its grip; on release the siblings' new order is sent. Pointer events, so it works by touch. */
function useDragOrder(onDrop: (ids: string[]) => void) {
  const drag = useRef<{ id: string; ids: string[]; y0: number; rects: DOMRect[] } | null>(null);
  const [moving, setMoving] = useState<{ id: string; dy: number } | null>(null);
  return {
    moving,
    grip: (id: string, ids: string[]) => ({
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        const group = e.currentTarget.closest("[data-group]")!;
        const rects = ids.map((x) => group.querySelector(`[data-block="${x}"]`)!.getBoundingClientRect());
        drag.current = { id, ids, y0: e.clientY, rects };
        e.currentTarget.setPointerCapture(e.pointerId);
        setMoving({ id, dy: 0 });
      },
      onPointerMove: (e: React.PointerEvent) => drag.current && setMoving({ id, dy: e.clientY - drag.current.y0 }),
      onPointerUp: (e: React.PointerEvent) => {
        const d = drag.current;
        drag.current = null;
        setMoving(null);
        if (!d) return;
        const from = d.ids.indexOf(d.id);
        const mid = d.rects[from].top + d.rects[from].height / 2 + (e.clientY - d.y0);
        const to = d.rects.filter((r, i) => i !== from && r.top + r.height / 2 < mid).length;
        const ids = d.ids.filter((x) => x !== d.id);
        ids.splice(to, 0, d.id);
        if (ids.join() !== d.ids.join()) onDrop(ids);
      },
      onPointerCancel: () => { drag.current = null; setMoving(null); },
      style: { touchAction: "none" } as React.CSSProperties,
    }),
  };
}

/** One task: the tick, the title, and one quiet line. */
function TaskRow({ task, meta, struck, onTick, onOpen, grip }: { task: Task; meta: ReactNode; struck: boolean; onTick: () => void; onOpen: () => void; grip?: ReactNode }) {
  return (
    <div className="flex items-start">
      {grip}
      <Tick done={struck} label={task.title} onClick={onTick} className="-ml-2.5" />
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 flex-col items-start py-2 pr-1 text-left">
        <span className={cn("break-words leading-snug", struck && "text-muted-foreground line-through")}>{task.title}</span>
        {meta && <span className="mt-0.5 line-clamp-1 text-sm text-muted-foreground">{meta}</span>}
      </button>
    </div>
  );
}

function Section({ title, count, hint, children }: { title: string; count?: number; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="pt-4">
      <div className="flex items-baseline gap-2 pb-0.5">
        <h2 className="text-[15px] font-semibold">{title}</h2>
        {count !== undefined && <span className="text-sm text-muted-foreground tabular-nums">{count}</span>}
        {hint && <span className="ml-auto text-xs text-muted-foreground">{hint}</span>}
      </div>
      {children}
    </section>
  );
}

/** "2 need a decision ›", "3 done today ›": one quiet line; what's behind it is one tap away. */
function QuietLine({ icon, children, onClick, className }: { icon: ReactNode; children: ReactNode; onClick: () => void; className?: string }) {
  return (
    <button type="button" onClick={onClick} className={cn("flex w-full items-center gap-2.5 py-2.5 text-left text-sm text-muted-foreground hover:text-foreground [&>svg]:size-[18px] [&>svg]:shrink-0", className)}>
      {icon}<span className="min-w-0 flex-1 truncate">{children}</span><ChevronRightIcon />
    </button>
  );
}

/**
 * "Add a task or talk…" at the bottom, by the thumb, riding above the keyboard. Typed words go in with Enter; the mic
 * records, then the words are added the same way. If adding doesn't go through, the words come back to the box.
 */
function Composer({ placeholder, onAdd }: { placeholder: string; onAdd: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState("");
  const [adding, setAdding] = useState(false);
  const keyboard = useKeyboardInset();
  const submit = async (words: string) => {
    if (!words.trim() || adding) return;
    setAdding(true);
    setText("");
    const ok = await onAdd(words.trim());
    setAdding(false);
    if (!ok) setText((now) => now || words);
  };
  const d = useDictation({ onText: (said) => void submit(said) });
  const live = d.phase === "recording";

  return (
    <ToBody>
      <div className="fixed inset-x-0 z-10 border-t bg-background px-3 py-2" style={{ bottom: keyboard > 0 ? `${keyboard}px` : ABOVE_NAV }}>
        {(d.message || d.kept) && d.phase === "idle" && (
          <p role="status" className="mx-auto mb-2 flex max-w-md items-center gap-3 rounded-lg bg-foreground px-3 py-2 text-sm text-background">
            <span className="flex-1">{d.message}</span>
            {d.kept && <button type="button" className="font-medium underline" onClick={d.retry}>Retry</button>}
            <button type="button" aria-label="Dismiss" onClick={d.dismiss}>✕</button>
          </p>
        )}
        <form className="mx-auto flex max-w-md items-center gap-2.5" onSubmit={(e) => { e.preventDefault(); void submit(text); }}>
          {live || d.phase === "sending" || adding ? (
            <p role="status" className="flex h-12 flex-1 items-center gap-2.5 rounded-2xl bg-muted px-4 text-[15px]">
              {live ? <><span className="size-2.5 animate-pulse rounded-full bg-live" />Listening · <span className="tabular-nums">{formatClock(d.seconds)}</span></>
                : <><LoaderCircleIcon className="size-4 animate-spin text-muted-foreground" /><span className="text-muted-foreground">{d.phase === "sending" ? <MindfulLine /> : "Adding…"}</span></>}
            </p>
          ) : (
            <input aria-label="Add a task" placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)} enterKeyHint="send"
              className="h-12 min-w-0 flex-1 rounded-2xl bg-muted px-4 text-base outline-none placeholder:text-muted-foreground" />
          )}
          {text.trim() && !live ? (
            <button type="submit" aria-label="Add" disabled={adding} className="grid h-12 w-14 shrink-0 place-items-center rounded-2xl bg-primary text-primary-foreground">
              <ArrowUpIcon className="size-6" />
            </button>
          ) : (
            <button type="button" onClick={d.toggle} disabled={d.phase === "sending" || adding} onMouseDown={(e) => e.preventDefault()}
              aria-label={live ? "Stop and add" : "Say a task"}
              className={cn("grid h-12 w-14 shrink-0 place-items-center rounded-2xl bg-primary text-primary-foreground shadow-lg shadow-primary/25 disabled:opacity-70",
                live && "animate-pulse bg-live text-live-foreground")}>
              {live ? <SquareIcon className="size-5 fill-current" /> : <MicIcon className="size-6" />}
            </button>
          )}
        </form>
      </div>
    </ToBody>
  );
}

type Toast = { text: string; action?: { label: string; run: () => void } };

/**
 * Tasks: every list in one view by when (Today, Upcoming, Anytime), or one list in your own order. Adding takes no
 * decisions: type or say it, and Gemini reads the day, time and project. Slipped tasks wait behind one quiet line.
 */
export function TasksScreen() {
  const t = useTasks();
  const day = useToday();
  const today = localDay();
  const [view, pickView] = useState<View>("all");
  const [sheet, setSheet] = useState<"lists" | "menu" | "done" | null>(null);
  const [sorts, setSorts] = useState<Record<string, Sort>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [deciding, setDeciding] = useState<Task[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [ticking, setTicking] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keyboard = useKeyboardInset();
  const drag = useDragOrder((ids) => void t.reorder(ids));

  // Opens on what you had last, once the lists are known.
  useEffect(() => {
    if (t.loading) return;
    void Promise.resolve().then(() => {
      let saved: string | null = null;
      try { saved = localStorage.getItem(LAST_VIEW); } catch { /* no storage: All tasks */ }
      if (saved === "mine" || (saved && t.lists.some((l) => l.id === saved))) pickView(saved);
    });
  }, [t.loading, t.lists]);
  // ?open=<id> (from Upcoming, Projects or a review) opens that task's sheet once the tasks are in, then leaves the address.
  useEffect(() => {
    if (t.loading) return;
    const id = new URLSearchParams(location.search).get("open");
    if (!id) return;
    history.replaceState(history.state, "", location.pathname);
    if (t.tasks.some((x) => x.id === id)) void Promise.resolve().then(() => setOpen(id));
  }, [t.loading, t.tasks]);
  const setView = (v: View) => {
    pickView(v);
    setShowAll(false);
    try { localStorage.setItem(LAST_VIEW, v); } catch { /* fine */ }
  };
  const say = (next: Toast) => {
    setToast(next);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 6000);
  };

  // A ticked task stays a moment where it was, struck through, before it joins the done pile.
  const shown = ticking.size ? t.tasks.map((x) => (ticking.has(x.id) ? { ...x, status: "open" as const } : x)) : t.tasks;
  const all = sections(shown, t.picks, today, t.order);
  const real = sections(t.tasks, t.picks, today, t.order);
  const names = new Map(t.lists.map((l) => [l.id, l.name]));
  const list = view === "all" ? undefined : view === "mine" ? null : view;
  const listName = view === "all" ? "Tasks" : view === "mine" ? "My Tasks" : names.get(view) ?? "List";
  const sort: Sort = sorts[view] ?? "mine";
  const tree = list === undefined ? [] : openTree(shown, list, sort);
  const listDone = list === undefined ? [] : doneTasks(t.tasks, list);
  const openTask = t.tasks.find((x) => x.id === open) ?? null;
  const openCount = (key: string | null) => t.tasks.filter((x) => x.status === "open" && !x.parent_id && x.project_id === key).length;

  const tick = (task: Task) => {
    if (ticking.has(task.id)) return;
    setTicking((s) => new Set(s).add(task.id));
    setTimeout(() => setTicking((s) => { const n = new Set(s); n.delete(task.id); return n; }), 1200);
    void t.update(task, { status: "done" });
    say({ text: `Done · ${real.doneToday.length + 1} today`, action: { label: "Undo", run: () => void t.update(task, { status: "open" }) } });
  };
  const remove = (task: Task) => {
    setOpen(null);
    void t.update(task, { status: "dropped" });
    say({ text: "Task deleted", action: { label: "Undo", run: () => void t.update(task, { status: "restore" }) } });
  };
  const add = async (text: string) => {
    const r = await t.addFromWords(text, list);
    if (!r) return false;
    if (r.tasks.length > 1) {
      say({ text: `Added ${r.tasks.length} tasks`, action: { label: "Undo", run: () => r.tasks.forEach((x) => void t.update(x, { status: "dropped" })) } });
    } else {
      const x = r.tasks[0];
      const step = sections([x, ...t.tasks], t.picks, today, t.order).today.some((y) => y.id === x.id);
      const where = [x.due_date ? dueLabel(x, today)!.text : list === undefined ? (step ? "Today" : "Anytime") : null, list === undefined && x.project_id ? names.get(x.project_id) : null]
        .filter(Boolean).join(" · ");
      say({ text: r.understood ? `Added${where ? ` · ${where}` : ""}` : "Added as typed", action: { label: "Change", run: () => setOpen(x.id) } });
    }
    return true;
  };
  const newList = async () => {
    const name = prompt("New list name")?.trim();
    if (!name) return;
    const created = await t.createList(name);
    if (created) setView(created.id);
  };
  const renameList = () => {
    const name = prompt("Rename list", listName)?.trim();
    if (name && list) void t.renameList(list, name);
  };

  /** The quiet line under a title: pick, project (in All tasks), day, repeat, steps, who it's for. */
  const meta = (task: Task, { day = true, project = list === undefined } = {}) => {
    const s = steps(t.tasks, task.id);
    const due = task.due_date ? dueLabel(task, today) : null;
    const parts = [
      project && task.project_id ? names.get(task.project_id) : null,
      day && due ? due.text : !day && task.due_time ? clock(task.due_time) : null,
      task.repeat ? `↻ ${task.repeat.every === 1 ? OFTEN[task.repeat.unit] : repeatLabel(task.repeat)!.toLowerCase()}` : null,
      s.total ? `${s.done} of ${s.total} steps` : null,
      task.committed_to ? `for ${task.committed_to}` : null,
    ].filter(Boolean).join(" · ");
    const pick = t.picks.includes(task.id);
    return pick ? <><span className="font-medium text-brand">★ Pick</span>{parts && ` · ${parts}`}</> : parts;
  };
  const row = (task: Task, opts?: { day?: boolean; project?: boolean }) => (
    <TaskRow key={task.id} task={task} meta={meta(task, opts)} struck={ticking.has(task.id)} onTick={() => tick(task)} onOpen={() => setOpen(task.id)} />
  );
  const anytime = showAll ? all.anytime : all.anytime.slice(0, ANYTIME_SHOWN);
  const nothingOpen = !t.loading && t.tasks.every((x) => x.status !== "open");
  const bottom = keyboard > 0 ? `${keyboard}px` : ABOVE_NAV;

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 pt-3 pb-[calc(9rem+env(safe-area-inset-bottom))]">
      {t.error && (
        <button type="button" onClick={() => t.setError(null)} role="alert" className="mb-2 rounded-lg bg-muted px-3 py-2 text-left text-sm">{t.error}</button>
      )}

      {/* What you're looking at is the heading; tap it for every list. A list's own options are in ⋯. */}
      <header className="flex items-center gap-1">
        <button type="button" onClick={() => setSheet("lists")} aria-haspopup="dialog"
          className="-ml-2 flex min-w-0 items-center gap-1.5 rounded-xl px-2 py-1 text-left hover:bg-muted">
          <h1 className="truncate text-2xl font-semibold tracking-tight">{listName}</h1>
          <ChevronDownIcon className="size-5 shrink-0 text-muted-foreground" />
        </button>
        <span className="flex-1" />
        {list !== undefined && (
          <button type="button" aria-label="List options" onClick={() => setSheet("menu")}
            className="grid size-10 place-items-center rounded-full text-muted-foreground hover:bg-muted"><EllipsisIcon className="size-5" /></button>
        )}
      </header>

      {t.loading ? <p className="pt-4 text-muted-foreground">Loading…</p> : list === undefined ? (
        <>
          <TodayNotices d={day} />
          <FeedbackLine d={day} />
          {real.decide.length > 0 && (
            <QuietLine icon={<SignpostIcon className="text-brand" />} onClick={() => setDeciding(real.decide)} className="border-b">
              {real.decide.length === 1 ? "1 needs a decision" : `${real.decide.length} need a decision`}
            </QuietLine>
          )}
          {nothingOpen ? (
            <p className="py-8 text-center text-muted-foreground">Nothing here yet. Type or say a task below.</p>
          ) : (
            <>
              <Section title="Today" count={all.today.length || undefined}>
                {all.today.length ? all.today.map((x) => row(x, { day: t.order !== null && (x.due_date ?? "") > today })) : (
                  <p className="py-2 text-sm text-muted-foreground">Nothing picked for today. Open a task to pick it, or say tomorrow&apos;s 3 in tonight&apos;s debrief.</p>
                )}
              </Section>
              <TodayMeetings d={day} />
              {all.upcoming.length > 0 && <Section title="Upcoming">{all.upcoming.map((x) => row(x))}</Section>}
              {all.anytime.length > 0 && (
                <Section title="Anytime" count={all.anytime.length} hint={all.anytime.every((x) => !x.due_date) && "no date"}>
                  {anytime.map((x) => row(x))}
                  {all.anytime.length > ANYTIME_SHOWN && (
                    <button type="button" onClick={() => setShowAll(!showAll)} className="py-2 pl-[30px] text-sm font-medium text-brand">
                      {showAll ? "Show fewer" : `Show all ${all.anytime.length}`}
                    </button>
                  )}
                </Section>
              )}
            </>
          )}
          {(real.doneToday.length > 0 || real.doneThisWeek > 0) && (
            <QuietLine icon={<CircleCheckIcon />} onClick={() => setSheet("done")} className="mt-4 border-t">
              {real.doneToday.length ? `${real.doneToday.length} done today` : "Nothing done yet today"} · {real.doneThisWeek} this week
            </QuietLine>
          )}
          <WeekLine d={day} />
          <GoalsLine d={day} />
        </>
      ) : (
        <>
          {tree.length === 0 ? (
            <p className="py-8 text-center text-muted-foreground">Nothing here yet. Type or say a task below.</p>
          ) : (
            <ul data-group className="flex flex-col pt-2">
              {tree.map(({ task }) => (
                <li key={task.id} data-block={task.id}
                  style={drag.moving?.id === task.id ? { transform: `translateY(${drag.moving.dy}px)`, position: "relative", zIndex: 10 } : undefined}
                  className={cn(drag.moving?.id === task.id && "rounded-xl bg-background shadow-lg ring-1 ring-border")}>
                  <TaskRow task={task} meta={meta(task)} struck={ticking.has(task.id)} onTick={() => tick(task)} onOpen={() => setOpen(task.id)}
                    grip={sort === "mine" ? (
                      <button type="button" aria-label="Drag to reorder" className="-ml-2 mt-2 cursor-grab p-1 text-muted-foreground/60" {...drag.grip(task.id, tree.map((g) => g.task.id))}>
                        <GripVerticalIcon className="size-4" />
                      </button>
                    ) : undefined} />
                </li>
              ))}
            </ul>
          )}
          {listDone.length > 0 && (
            <section className="flex flex-col pt-2">
              <button type="button" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)} className="flex items-center gap-1 py-2 text-sm text-muted-foreground">
                <ChevronDownIcon className={cn("size-4 transition-transform", !showDone && "-rotate-90")} />
                Completed ({listDone.length})
              </button>
              {showDone && listDone.map((task) => (
                <div key={task.id} className="flex items-start">
                  <Tick done label={task.title} onClick={() => void t.update(task, { status: "open" })} className="-ml-2.5" />
                  <button type="button" onClick={() => setOpen(task.id)} className="py-2 text-left text-muted-foreground line-through">{task.title}</button>
                </div>
              ))}
            </section>
          )}
        </>
      )}

      <Composer placeholder={list === undefined ? "Add a task or talk…" : `Add to ${listName} or talk…`} onAdd={add} />

      {toast && (
        <ToBody>
          <div role="status" className="fixed inset-x-4 z-20 mx-auto flex max-w-md items-center justify-between gap-3 rounded-xl bg-foreground px-4 py-3 text-sm text-background shadow-lg"
            style={{ bottom: `calc(${bottom} + 4.5rem)` }}>
            <span className="min-w-0 truncate">{toast.text}</span>
            {toast.action && (
              <button type="button" className="shrink-0 font-semibold underline" onClick={() => { toast.action!.run(); setToast(null); }}>{toast.action.label}</button>
            )}
          </div>
        </ToBody>
      )}

      {sheet === "lists" && (
        <Sheet label="Lists" onClose={() => setSheet(null)}>
          <SheetTitle>Lists</SheetTitle>
          <MenuRow icon={LayersIcon} label="All tasks" hint={String(t.tasks.filter((x) => x.status === "open" && !x.parent_id).length || "")} current={view === "all"}
            onClick={() => { setView("all"); setSheet(null); }} />
          <MenuRow icon={InboxIcon} label="My Tasks" hint={String(openCount(null) || "")} current={view === "mine"} onClick={() => { setView("mine"); setSheet(null); }} />
          {t.lists.map((l) => (
            <MenuRow key={l.id} icon={ListIcon} label={l.name} hint={String(openCount(l.id) || "")} current={view === l.id} onClick={() => { setView(l.id); setSheet(null); }} />
          ))}
          <div className="mx-3 my-1 border-t" />
          <MenuRow icon={PlusIcon} label="New list" onClick={() => { setSheet(null); void newList(); }} />
        </Sheet>
      )}
      {sheet === "menu" && list !== undefined && (
        <Sheet label="List options" onClose={() => setSheet(null)}>
          <SheetTitle>{listName}</SheetTitle>
          <MenuRow icon={sort === "mine" ? CheckIcon : ArrowDownUpIcon} label="My order" onClick={() => { setSorts((x) => ({ ...x, [view]: "mine" })); setSheet(null); }} current={sort === "mine"} />
          <MenuRow icon={sort === "date" ? CheckIcon : CalendarIcon} label="By date" onClick={() => { setSorts((x) => ({ ...x, [view]: "date" })); setSheet(null); }} current={sort === "date"} />
          {list && (
            <>
              <div className="mx-3 my-1 border-t" />
              <MenuRow icon={PencilIcon} label="Rename list" onClick={() => { setSheet(null); renameList(); }} />
              <MenuRow icon={EyeOffIcon} label="Hide list" hint={tree.length ? "when it's empty" : undefined} disabled={tree.length > 0}
                onClick={() => { void t.hideList(list); setView("all"); setSheet(null); }} />
            </>
          )}
        </Sheet>
      )}
      {sheet === "done" && (
        <Sheet label="Done" onClose={() => setSheet(null)}>
          <SheetTitle hint={`${real.doneThisWeek} this week`}>{real.doneToday.length ? `${real.doneToday.length} done today` : "Nothing done yet today"}</SheetTitle>
          <div className="flex flex-col px-3">
            {real.doneToday.map((task) => (
              <div key={task.id} className="flex items-start">
                <Tick done label={task.title} onClick={() => void t.update(task, { status: "open" })} className="-ml-2.5" />
                <span className="flex min-w-0 flex-col py-2">
                  <span className="break-words text-muted-foreground line-through">{task.title}</span>
                  <span className="text-sm text-muted-foreground">{[timeOfDay(task.completed_at!), task.project_id && names.get(task.project_id)].filter(Boolean).join(" · ")}</span>
                </span>
              </div>
            ))}
            {real.doneToday.length > 0 && <p className="py-2 text-sm text-muted-foreground">Tap a tick to bring one back.</p>}
          </div>
        </Sheet>
      )}

      {deciding && (
        <DecideSheet
          queue={deciding}
          names={names}
          today={today}
          onChange={(task, c) => void t.update(task, c)}
          onBreakdown={t.breakdown}
          onAddSteps={(task, titles) => void (async () => {
            for (const title of [...titles].reverse()) await t.create({ title, parent_id: task.id });   // each goes on top: last first
            await t.update(task, { due_date: today, decided: true });
          })()}
          onClose={(allDecided, gone) => {
            setDeciding(null);
            if (allDecided) say(gone ? { text: gone.text, action: { label: "Undo", run: gone.undo } } : { text: "All decided" });
          }}
        />
      )}
      {openTask && (
        <TaskSheet
          key={openTask.id}
          task={openTask}
          tasks={t.tasks}
          lists={t.lists}
          picked={t.picks.includes(openTask.id)}
          picksFull={t.picks.length >= 3}
          canStart={!t.timer.running}
          today={today}
          onChange={(task, c) => void t.update(task, c)}
          onCreate={(fields) => void t.create(fields)}
          onPick={(on) => void t.setPick(openTask, on)}
          onStart={() => void t.startTimer(openTask)}
          onDelete={() => remove(openTask)}
          onClose={() => setOpen(null)}
        />
      )}
    </main>
  );
}
