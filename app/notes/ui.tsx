"use client";

import { useRef, useState, type ReactNode } from "react";
import { ArchiveIcon, ArchiveRestoreIcon, ChevronLeftIcon, CloudOffIcon } from "lucide-react";
import { Mark } from "@/components/mark/mark";
import { MindfulLine } from "@/components/mindful";
import { matchLine, titleOf, type Library, type Note } from "@/lib/notes/model";
import { dayLabel, localDay } from "@/lib/time";
import { cn, swipeCommits } from "@/lib/utils";

export { MenuRow, Sheet, SheetTitle } from "@/components/sheet";

/** The top of a screen below Home: back, where you came from, and a few actions on the right. */
export function Header({ crumb, onBack, children }: { crumb: string; onBack: () => void; children?: ReactNode }) {
  return (
    <header className="flex h-14 items-center gap-1 px-1.5">
      <button type="button" onClick={onBack} className="flex h-11 min-w-0 items-center gap-1 rounded-full pr-3 pl-1 text-sm text-muted-foreground hover:bg-muted">
        <ChevronLeftIcon className="size-6 shrink-0 text-foreground" /><span className="truncate">{crumb}</span>
      </button>
      <span className="flex-1" />
      {children}
    </header>
  );
}

export function IconButton({ label, onClick, children, className }: { label: string; onClick: () => void; children: ReactNode; className?: string }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick}
      className={cn("grid size-11 shrink-0 place-items-center rounded-full text-foreground hover:bg-muted [&_svg]:size-[22px]", className)}>
      {children}
    </button>
  );
}

export function Section({ title, count, hint, children, className }: { title?: string; count?: number; hint?: string; children?: ReactNode; className?: string }) {
  return (
    <section className={cn("px-5 pt-5", className)}>
      {title && (
        <div className="flex items-baseline gap-2 pb-1">
          <h2 className="text-sm font-semibold">{title}</h2>
          {count !== undefined && <span className="text-sm text-muted-foreground tabular-nums">{count}</span>}
          {hint && <span className="ml-auto text-xs text-muted-foreground">{hint}</span>}
        </div>
      )}
      <div>{children}</div>
    </section>
  );
}

/** A breath while it's being written down, "Will transcribe when you're online", or why it didn't go through (+ Retry on the phone that has the audio). */
export function StatusLine({ note, canRetry, onRetry }: { note: Note; canRetry: boolean; onRetry: () => void }) {
  if (!note.status) return null;
  return (
    <p role="status" className={cn("mt-1 flex items-center gap-1.5 text-sm", note.status === "failed" ? "text-destructive" : "text-muted-foreground")}>
      {note.status === "transcribing" && <><Mark kind="line" size={16} busy className="shrink-0 text-brand" /><MindfulLine /></>}
      {note.status === "queued" && <><CloudOffIcon className="size-4" /> Will transcribe when you&apos;re online</>}
      {note.status === "failed" && (
        <>
          <span className="min-w-0 break-words">Didn&apos;t go through{note.error ? `: ${note.error}` : ""}</span>
          {canRetry && (
            <button type="button" className="shrink-0 font-medium underline" onClick={(e) => { e.stopPropagation(); onRetry(); }}>Retry</button>
          )}
        </>
      )}
    </p>
  );
}

/** A note's text for a two-line preview: Markdown marks dropped, the line used as its title skipped. */
function preview(body: string, skipFirst: boolean) {
  const lines = body.split("\n")
    .filter((l) => !/^\s*(```|~~~|---\s*$|\|?[\s:|-]+\|[\s:|-]*$)/.test(l))                   // fences, rules, table rules
    .map((l) => l.replace(/^\s*(#{1,6}\s+|>\s*|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/, "").replace(/\*\*|__|`/g, "")
      .replace(/^\||\|$/g, "").replace(/\s*\|\s*/g, " · ").trim())
    .filter(Boolean);
  return (skipFirst ? lines.slice(1) : lines).join(" · ");
}

/** Text with the searched words marked. */
function Marked({ text, words }: { text: string; words?: string[] }) {
  if (!words?.length) return text;
  const parts = text.split(new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi"));
  return parts.map((p, i) => (i % 2 ? <mark key={i} className="rounded-sm bg-primary/20 text-inherit">{p}</mark> : p));
}

export const dayOf = (at: string) => dayLabel(localDay(new Date(at)), localDay());
/** "today", "yesterday", "Tue 6 Oct": for the middle of a sentence. */
export const dayWord = (at: string) => dayOf(at).replace(/^(Today|Yesterday)$/, (d) => d.toLowerCase());

/**
 * One note in a list: its title (or first line), a preview, when, and where it lives. With `onArchive`, the way Keep
 * does it: on the phone a swipe left or right archives it (or brings it back from Archive); on the laptop an archive
 * button shows while the pointer is over the row. With `match` (a search's words), the line that matched shows
 * instead of the preview, and the words are marked.
 */
export function NoteRow({ lib, note, onOpen, onArchive, topic, match, canRetry = false, onRetry = () => {} }: {
  lib: Library; note: Note; onOpen: () => void; onArchive?: () => void; topic?: string | null; match?: string[]; canRetry?: boolean; onRetry?: () => void;
}) {
  const own = note.title.trim() || lib.meta.get(note.id)?.title.trim();
  const title = titleOf(lib, note);
  const text = (match?.length && matchLine(note.body, match)) || preview(note.body, !own);
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [gone, setGone] = useState(0);                          // -1 or 1 while it flies out after a swipe
  const touch = useRef<{ id: number; x: number; y: number; t: number; sideways: boolean | null } | null>(null);
  const swiped = useRef(false);                                 // swallows the click a swipe may end with
  const Icon = note.archived ? ArchiveRestoreIcon : ArchiveIcon;
  const action = note.archived ? "Unarchive" : "Archive";

  const end = (e: React.PointerEvent<HTMLButtonElement>) => {
    const t = touch.current;
    touch.current = null;
    if (!t?.sideways) return;
    setDragging(false);
    swiped.current = true;
    const moved = e.clientX - t.x;
    if (onArchive && swipeCommits(moved, e.timeStamp - t.t, e.currentTarget.offsetWidth)) {
      setGone(moved > 0 ? 1 : -1);
      setTimeout(() => { onArchive(); setGone(0); setDx(0); }, 170);
    } else setDx(0);
  };

  return (
    <div className="group relative -mx-3 border-t border-border/70 first:border-t-0">
      {(dx !== 0 || gone !== 0) && (
        <div aria-hidden className={cn("absolute inset-0 flex items-center rounded-xl bg-muted px-4 text-muted-foreground", dx > 0 || gone > 0 ? "justify-start" : "justify-end")}>
          <Icon className="size-5" />
        </div>
      )}
      <button type="button"
        onClick={() => { if (swiped.current) swiped.current = false; else onOpen(); }}
        onPointerDown={(e) => {
          swiped.current = false;
          if (onArchive && e.pointerType !== "mouse") touch.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, sideways: null };
        }}
        onPointerMove={(e) => {
          const t = touch.current;
          if (!t || t.id !== e.pointerId) return;
          const [mx, my] = [e.clientX - t.x, e.clientY - t.y];
          if (t.sideways === null) {
            if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
            t.sideways = Math.abs(mx) > Math.abs(my) * 1.2;           // mostly up or down: it's a scroll, leave it be
            if (!t.sideways) { touch.current = null; return; }
            try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the pointer already ended */ }
            setDragging(true);
          }
          setDx(mx);
        }}
        onPointerUp={end}
        onPointerCancel={() => { touch.current = null; setDragging(false); setDx(0); }}
        style={{
          touchAction: onArchive ? "pan-y" : undefined,
          transform: gone ? `translateX(${gone * 110}%)` : dx ? `translateX(${dx}px)` : undefined,
          transition: dragging ? "none" : "transform 170ms ease-out",
        }}
        className="relative block w-full rounded-xl bg-background px-3 py-2.5 text-left hover:bg-muted">
        <span className={cn("line-clamp-2 text-base leading-snug break-words", own ? "font-medium" : "font-normal", onArchive && "lg:pr-8")}>
          {title ? <Marked text={title} words={match} /> : <span className="text-muted-foreground">Empty note</span>}
        </span>
        {text && <span className="mt-0.5 line-clamp-2 text-sm leading-snug break-words text-muted-foreground"><Marked text={text} words={match} /></span>}
        <span className="mt-1 block text-xs text-muted-foreground">
          {dayOf(note.updated_at)}{note.voice && " · voice"}{note.archived && " · archived"}{topic && <> · <span className="text-brand">{topic}</span></>}
        </span>
        <StatusLine note={note} canRetry={canRetry} onRetry={onRetry} />
      </button>
      {onArchive && (
        // Only where there's a pointer to hover with (Tailwind's hover variants need it); on a phone it's the swipe.
        <button type="button" aria-label={action} title={action} onClick={onArchive}
          className="pointer-events-none absolute top-2 right-2 grid size-9 place-items-center rounded-full bg-background text-muted-foreground opacity-0 shadow-sm ring-1 ring-border transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100">
          <Icon className="size-[18px]" />
        </button>
      )}
    </div>
  );
}

export function TopicRow({ name, count, last, onOpen, thread }: { name: string; count: number; last: string; onOpen: () => void; thread?: boolean }) {
  return (
    <button type="button" onClick={onOpen} className="-mx-3 flex w-[calc(100%+1.5rem)] items-baseline gap-3 rounded-xl border-t border-border/70 px-3 py-3 text-left first:border-t-0 hover:bg-muted">
      <span className="min-w-0 flex-1 truncate text-base">{thread && <span className="mr-1.5 text-brand" aria-hidden>∿</span>}{name}</span>
      <span className="shrink-0 text-sm text-muted-foreground tabular-nums">{count} · {dayWord(last)}</span>
    </button>
  );
}
