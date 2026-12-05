"use client";

import { useRef, useState, type ReactNode, type RefObject } from "react";
import {
  ALargeSmallIcon, BoldIcon, ChevronLeftIcon, CodeIcon, Heading1Icon, Heading2Icon, Heading3Icon, HeadingIcon, ItalicIcon,
  Link2Icon, ListChecksIcon, ListIcon, ListIndentDecreaseIcon, ListIndentIncreaseIcon, ListOrderedIcon,
  StrikethroughIcon, TextQuoteIcon, Undo2Icon, PlayIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { Format, LineKind } from "./editor/format";
import type { EditorHandle, History } from "./editor/markdown-editor";
import { buzz } from "@/lib/native";

const HOLD_MS = 450;

/**
 * One button. Pressing it never takes the cursor out of the note (no keyboard flicker on the phone). With `onHold`,
 * holding it (finger or mouse) does a second thing instead, with a short buzz, and the tap that ends the hold is
 * dropped. `dim`: shown faded but still there to hold.
 */
function Tool({ label, keys, hold, onClick, onHold, active, disabled, dim, children }: {
  label: string; keys?: string; hold?: string; onClick: () => void; onHold?: () => void; active?: boolean; disabled?: boolean; dim?: boolean;
  children: ReactNode;
}) {
  const timer = useRef(0);
  const held = useRef(false);
  const stop = () => clearTimeout(timer.current);
  return (
    <button type="button" aria-label={label} title={`${label}${keys ? ` (${keys})` : ""}${hold ? `. Hold: ${hold}` : ""}`} aria-pressed={active}
      disabled={disabled}
      onPointerDown={(e) => {
        e.preventDefault();
        held.current = false;
        if (onHold) timer.current = window.setTimeout(() => { held.current = true; buzz(12); onHold(); }, HOLD_MS);
      }}
      onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop}
      onContextMenu={(e) => { if (onHold) e.preventDefault(); }}
      onClick={() => { if (held.current) held.current = false; else onClick(); }}
      className={cn("grid size-11 shrink-0 select-none place-items-center rounded-xl hover:bg-muted disabled:opacity-35 disabled:hover:bg-transparent [&_svg]:size-5",
        dim && "opacity-35", active && "bg-accent text-accent-foreground hover:bg-accent")}>
      {children}
    </button>
  );
}

const HEADING_ICON = { h1: Heading1Icon, h2: Heading2Icon, h3: Heading3Icon } as const;
const NEXT_HEADING: Record<string, LineKind> = { h1: "h2", h2: "h3", h3: "plain" };
const LISTS = ["bullet", "ordered", "task"];

/**
 * The note's toolbar while typing, kept to a few buttons the way Google Docs does it: Text style and Lists each open
 * their own row (back with ‹), Link a note acts at once, Undo stays at the right. Held: Lists puts today's date at
 * the start of the title and the cursor after it (`onDate`), Undo redoes. A button is lit while what it does is on where the cursor is; tapping it again takes it off. The
 * heading button steps H1 → H2 → H3 → off.
 */
export function EditToolbar({ editor, hist, format, onRead, onDate }: {
  editor: RefObject<EditorHandle | null>; hist: History; format: Format; onRead?: () => void; onDate: () => void;
}) {
  const [row, setRow] = useState<"main" | "text" | "list">("main");
  const ed = () => editor.current;
  const heading = format.line in HEADING_ICON ? (format.line as keyof typeof HEADING_ICON) : null;
  const Heading = heading ? HEADING_ICON[heading] : HeadingIcon;
  const inList = LISTS.includes(format.line);
  const line = (kind: LineKind) => ed()?.line(format.line === kind ? "plain" : kind);
  const back = <Tool label="Back" onClick={() => setRow("main")}><ChevronLeftIcon /></Tool>;

  return (
    <div className="mx-auto flex max-w-2xl items-center gap-0.5 px-2 py-1">
      {row === "main" && (
        <>
          <Tool label="Text style" active={format.bold || format.italic || format.strike || format.code || !!heading || format.line === "quote"}
            onClick={() => setRow("text")}><ALargeSmallIcon /></Tool>
          <Tool label="Lists" hold="today's date in the title" active={inList} onClick={() => setRow("list")} onHold={onDate}><ListIcon /></Tool>
          <Tool label="Link a note" onClick={() => ed()?.startLink()}><Link2Icon /></Tool>
          <span className="flex-1" />
          {onRead && <Tool label="Read it (the reader)" onClick={onRead}><PlayIcon /></Tool>}
          <span className="flex-1" />
          <Tool label="Undo" keys="Ctrl+Z" hold="redo (Ctrl+Y)" dim={!hist.undo} disabled={!hist.undo && !hist.redo}
            onClick={() => ed()?.undo()} onHold={() => ed()?.redo()}><Undo2Icon /></Tool>
        </>
      )}
      {row === "text" && (
        <>
          {back}
          <Tool label="Bold" keys="Ctrl+B" active={format.bold} onClick={() => ed()?.inline("**")}><BoldIcon /></Tool>
          <Tool label="Italic" keys="Ctrl+I" active={format.italic} onClick={() => ed()?.inline("*")}><ItalicIcon /></Tool>
          <Tool label="Strikethrough" active={format.strike} onClick={() => ed()?.inline("~~")}><StrikethroughIcon /></Tool>
          <Tool label={heading ? `Heading ${heading.slice(1)} (tap for the next size)` : "Heading"} active={!!heading}
            onClick={() => ed()?.line(heading ? NEXT_HEADING[heading] : "h1")}><Heading /></Tool>
          <Tool label="Quote" active={format.line === "quote"} onClick={() => line("quote")}><TextQuoteIcon /></Tool>
          <Tool label="Code" active={format.code} onClick={() => ed()?.inline("`")}><CodeIcon /></Tool>
        </>
      )}
      {row === "list" && (
        <>
          {back}
          <Tool label="Bullets" active={format.line === "bullet"} onClick={() => line("bullet")}><ListIcon /></Tool>
          <Tool label="Numbers" active={format.line === "ordered"} onClick={() => line("ordered")}><ListOrderedIcon /></Tool>
          <Tool label="Checkboxes" active={format.line === "task"} onClick={() => line("task")}><ListChecksIcon /></Tool>
          <Tool label="Move out" keys="Shift+Tab" disabled={!inList} onClick={() => ed()?.shift("out")}><ListIndentDecreaseIcon /></Tool>
          <Tool label="Move in" keys="Tab" disabled={!inList} onClick={() => ed()?.shift("in")}><ListIndentIncreaseIcon /></Tool>
        </>
      )}
    </div>
  );
}
