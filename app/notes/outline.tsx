"use client";

import { useSyncExternalStore } from "react";
import { ChevronRightIcon } from "lucide-react";
import { newNotes, notesIn, otherNotes, outline, shelves, titleOf, type Note, type Outline } from "@/lib/notes/model";
import { cn } from "@/lib/utils";
import type { Ctx } from "./home";
import { dayWord } from "./ui";

// Which rows are open, kept on this device (a per-device convenience, so localStorage). New starts open, topics closed.
const KEY = "saxi:notes-outline-open";
const listeners = new Set<() => void>();
let memory = "{}";                                        // when storage is blocked, the choice lasts until the page closes
const readRaw = () => { try { return localStorage.getItem(KEY) ?? memory; } catch { return memory; } };

function useOpen() {
  const raw = useSyncExternalStore((cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; }, readRaw, () => "{}");
  let state: Record<string, boolean> = {};
  try { state = JSON.parse(raw); } catch { /* a bad value: all closed */ }
  const isOpen = (id: string) => state[id] ?? id === "new";
  const toggle = (id: string) => {
    memory = JSON.stringify({ ...state, [id]: !isOpen(id) });
    try { localStorage.setItem(KEY, memory); } catch { /* private window: kept in memory */ }
    listeners.forEach((l) => l());
  };
  return { isOpen, toggle };
}

/**
 * Notes Home as an outline (Upgrades C1, his ask: "Workflowy-like", a branch holds 3–6 things): New, each topic with a
 * chevron (its subtopics, then its own notes), threads, Other notes. A chevron opens a row in place; a name opens the
 * topic's page with the librarian's summary.
 */
export function OutlineView({ ctx }: { ctx: Ctx }) {
  const { isOpen, toggle } = useOpen();
  const tree = outline(ctx.lib);
  const filed = new Set(ctx.lib.topics.flatMap((t) => notesIn(ctx.lib, t).map((n) => n.id)));
  const fresh = newNotes(ctx.lib).filter((n) => !filed.has(n.id));
  const other = otherNotes(ctx.lib);
  const threads = shelves(ctx.lib, "thread");

  const noteRow = (n: Note) => (
    <li key={n.id}>
      <button type="button" onClick={() => ctx.go({ kind: "note", id: n.id })} className="flex w-full items-baseline gap-2.5 rounded-lg py-1.5 pr-2 text-left hover:bg-muted">
        <span aria-hidden className="w-4 shrink-0 text-center text-muted-foreground">•</span>
        <span className="min-w-0 flex-1 truncate text-[15px]">{titleOf(ctx.lib, n) || "Untitled"}</span>
        <span className="shrink-0 text-xs text-muted-foreground">{dayWord(n.updated_at)}</span>
      </button>
    </li>
  );
  const row = (id: string, name: React.ReactNode, count: number, onName: (() => void) | null, children: React.ReactNode, top = false) => {
    const open = isOpen(id);
    return (
      <li key={id}>
        <div className="flex items-center">
          <button type="button" onClick={() => toggle(id)} aria-expanded={open} aria-label={open ? "Close" : "Open"}
            className="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted">
            <ChevronRightIcon className={cn("size-4 transition-transform", open && "rotate-90")} />
          </button>
          <button type="button" onClick={onName ?? (() => toggle(id))} className="flex min-w-0 flex-1 items-baseline gap-2 rounded-lg py-1.5 pr-2 text-left hover:bg-muted">
            <span className={cn("min-w-0 flex-1 truncate", top ? "text-base font-semibold" : "text-[15px] font-medium")}>{name}</span>
            <span className="shrink-0 text-sm text-muted-foreground tabular-nums">{count}</span>
          </button>
        </div>
        {open && <ul className="ml-4 border-l border-border/70 pl-2">{children}</ul>}
      </li>
    );
  };
  const topic = (o: Outline, top: boolean): React.ReactNode => row(o.topic.id, o.topic.name, o.count, () => ctx.go({ kind: "topic", id: o.topic.id }),
    <>{o.subtopics.map((s) => topic(s, false))}{o.notes.map(noteRow)}</>, top);

  if (!fresh.length && !tree.length && !threads.length && !other.length) {
    return <p className="px-5 pt-[12vh] text-center text-lg text-muted-foreground">Notes you add appear here.</p>;
  }
  return (
    <ul className="flex flex-col gap-0.5 px-3 pt-1">
      {fresh.length > 0 && row("new", "New", fresh.length, () => ctx.go({ kind: "new" }), fresh.map(noteRow), true)}
      {tree.map((o) => topic(o, true))}
      {threads.length > 0 && row("threads", "Threads", threads.length, null, threads.map((s) => (
        <li key={s.topic.id}>
          <button type="button" onClick={() => ctx.go({ kind: "topic", id: s.topic.id })} className="flex w-full items-baseline gap-2.5 rounded-lg py-1.5 pr-2 text-left hover:bg-muted">
            <span aria-hidden className="w-4 shrink-0 text-center text-brand">∿</span>
            <span className="min-w-0 flex-1 truncate text-[15px]">{s.topic.name}</span>
            <span className="shrink-0 text-sm text-muted-foreground tabular-nums">{s.count}</span>
          </button>
        </li>
      )), true)}
      {other.length > 0 && row("other", "Other notes", other.length, () => ctx.go({ kind: "other" }), other.map(noteRow), true)}
    </ul>
  );
}
