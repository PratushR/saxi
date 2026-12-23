"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArchiveIcon, ArchiveRestoreIcon, CheckIcon, CopyIcon, DownloadIcon, EllipsisIcon, FolderInputIcon, HistoryIcon, Link2Icon,
  RotateCcwIcon, Trash2Icon, PlayIcon,
} from "lucide-react";
import { DictateButton } from "@/components/dictate-button";
import { ABOVE_NAV, useKeyboardInset } from "@/components/use-keyboard";
import { Button } from "@/components/ui/button";
import { noteAsMarkdown, noteFile } from "@/lib/notes/markdown";
import {
  insertAt, isNew, linkedFrom, linkSuggestions, relatedTo, resolveLink, threadsOf, titleOf, type Note,
} from "@/lib/notes/model";
import { createClient } from "@/lib/supabase/client";
import { dayLabel, localDay, timeOfDay } from "@/lib/time";
import { copy, download } from "./actions";
import type { Format } from "./editor/format";
import { MarkdownEditor, type EditorHandle, type History } from "./editor/markdown-editor";
import type { LinkTarget } from "./editor/live-preview";
import type { Ctx } from "./home";
import { Reader } from "./reader";
import { EditToolbar } from "./toolbar";
import { dayWord, Header, IconButton, MenuRow, Sheet, SheetTitle, StatusLine } from "./ui";

type Version = { id: string; title: string; body: string; saved_at: string };

/** Earlier versions of one note, newest first, each with Restore. Needs a connection. */
function Versions({ noteId, online, onRestore }: { noteId: string; online: boolean; onRestore: (id: string) => void }) {
  const [list, setList] = useState<Version[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    createClient().from("note_versions").select("id, title, body, saved_at").eq("note_id", noteId)
      .order("saved_at", { ascending: false }).limit(50)
      .then(({ data, error }) => (error ? setError(error.message) : setList(data as Version[])));
  }, [noteId]);
  const today = localDay();
  if (error || !online) return <p className="px-3 py-2 text-sm text-muted-foreground">Version history needs a connection.</p>;
  if (!list) return <p className="px-3 py-2 text-sm text-muted-foreground">Loading…</p>;
  if (!list.length) return <p className="px-3 py-2 text-sm text-muted-foreground">No earlier versions yet. One is kept each time you come back to edit after a 10-minute pause, and before every change Saxi or the librarian makes.</p>;
  return list.map((v) => (
    <div key={v.id} className="flex items-start gap-2 border-t px-3 py-2.5 first-of-type:border-t-0">
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted-foreground">{dayLabel(localDay(new Date(v.saved_at)), today)}, {timeOfDay(v.saved_at)}</p>
        {v.title && <p className="truncate text-sm font-medium">{v.title}</p>}
        <p className="line-clamp-2 text-sm whitespace-pre-wrap">{v.body || "(empty)"}</p>
      </div>
      <Button type="button" variant="outline" size="sm"
        onClick={() => { if (confirm("Restore this version? What's there now is kept as a version too.")) onRestore(v.id); }}>
        Restore
      </Button>
    </div>
  ));
}

/** Notes linked to this one, in a small titled group under the note. */
function Linked({ ctx, title, notes }: { ctx: Ctx; title: string; notes: Note[] }) {
  if (!notes.length) return null;
  return (
    <section className="mt-6 border-t pt-3">
      <h2 className="mb-1 text-xs font-medium text-muted-foreground">{title}</h2>
      {notes.map((n) => (
        <button key={n.id} type="button" onClick={() => ctx.go({ kind: "note", id: n.id })}
          className="-mx-2 block w-[calc(100%+1rem)] rounded-lg px-2 py-1.5 text-left text-[15px] hover:bg-muted">
          {titleOf(ctx.lib, n) || "Empty note"}
          <span className="ml-2 text-xs text-muted-foreground">{ctx.topicName(ctx.lib.meta.get(n.id)?.topic_id) ?? ""}</span>
        </button>
      ))}
    </section>
  );
}

/**
 * One note, one surface: formatted as you read it, and editable where you tap, like Obsidian's live preview. Raw
 * Markdown shows only on the line being typed. Every change saves as you make it (on the phone first, then the
 * server). The toolbar appears while typing; the mic dictates at the cursor, or at the end when you're just reading.
 */
export function NotePage({ ctx, note, focusOnOpen, onChange, onRestore, onDeleteForever, onChangeTopic }: {
  ctx: Ctx;
  note: Note;
  focusOnOpen: boolean;
  /** Fields that changed; the shell lays them over the newest copy of the note. */
  onChange: (fields: Partial<Note>) => void;
  onRestore: (versionId: string) => Promise<boolean>;
  onDeleteForever: () => void;
  onChangeTopic: (topicId: string | null) => Promise<string | null>;
}) {
  const [sheet, setSheet] = useState<"menu" | "history" | "topic" | null>(null);
  const [typing, setTyping] = useState(false);                  // the editor has focus: show the toolbar
  const [reading, setReading] = useState(false);                // the reader is open (Upgrades C6)
  const [linkQuery, setLinkQuery] = useState<string | null>(null);
  const [hist, setHist] = useState<History>({ undo: false, redo: false });
  const [format, setFormat] = useState<Format>({ bold: false, italic: false, strike: false, code: false, line: "plain" });
  const keyboard = useKeyboardInset();
  const editor = useRef<EditorHandle>(null);
  const title = useRef<HTMLTextAreaElement>(null);
  const lastField = useRef<"title" | "body" | null>(null);       // where the mic's words go
  const latest = useRef(note);
  useEffect(() => { latest.current = note; });

  const trashed = Boolean(note.trashed_at);
  const meta = ctx.lib.meta.get(note.id);
  const topicId = meta?.topic_id;
  const topic = ctx.topicName(topicId);
  const place = trashed ? "Trash" : note.archived ? "Archive" : topic ?? (isNew(ctx.lib, note) ? "New" : "Other notes");
  const set = onChange;
  const close = () => setSheet(null);
  const suggestions = linkQuery !== null ? linkSuggestions(ctx.lib, linkQuery, note.id) : [];

  const open = (target: LinkTarget) => {
    if ("wiki" in target) {
      const to = resolveLink(ctx.lib, target.wiki);
      if (to && "note" in to) ctx.go({ kind: "note", id: to.note.id });
      else if (to) ctx.go({ kind: "topic", id: to.topic.id });
    } else if (target.href.startsWith("note:")) ctx.go({ kind: "note", id: target.href.slice(5) });
    else window.open(target.href, "_blank", "noopener,noreferrer");
  };
  const dictated = (text: string) => {
    if (lastField.current === "title" && title.current) {
      const el = title.current;
      const { value, caret } = insertAt(el.value, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, text, true);
      set({ title: value });
      requestAnimationFrame(() => el.setSelectionRange(caret, caret));
    } else {
      editor.current?.insert(text, lastField.current === "body");
    }
  };
  // Holding Lists: today's date starts the title (once) and the cursor goes to the title's end, to name the rest.
  const datedTitle = () => {
    const el = title.current;
    if (!el) return;
    const day = localDay();
    const value = el.value.startsWith(day) ? el.value : `${day} ${el.value.trimStart()}`;
    set({ title: value });
    el.focus();
    requestAnimationFrame(() => el.setSelectionRange(value.length, value.length));
  };
  const bottom = keyboard > 0 ? `${keyboard}px` : ABOVE_NAV;

  return (
    <div className="pb-40">
      <Header crumb={place} onBack={ctx.back}>
        {!trashed && (
          <IconButton label={note.archived ? "Unarchive" : "Archive"} onClick={() => { ctx.archive(latest.current); ctx.back(); }}>
            {note.archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
          </IconButton>
        )}
        <IconButton label="More" onClick={() => setSheet("menu")}><EllipsisIcon /></IconButton>
      </Header>

      {trashed && (
        <p className="mx-5 mb-3 rounded-xl bg-muted px-3 py-2 text-sm">
          In Trash. <button type="button" className="font-medium underline" onClick={() => set({ trashed_at: null })}>Restore</button>
        </p>
      )}

      <div className="px-5">
        {/* The librarian's title shows as the title; editing it makes it his. Enter moves on to the text. */}
        <textarea ref={title} rows={1} aria-label="Title" placeholder="Title" value={note.title || meta?.title || ""} disabled={trashed}
          onChange={(e) => set({ title: e.target.value.replace(/\n/g, " ") })}
          onFocus={() => { lastField.current = "title"; }}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); editor.current?.focus(); }
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r") {          // today's date, as in the note
              e.preventDefault();
              const el = e.currentTarget;
              const { value, caret } = insertAt(el.value, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, localDay(), true);
              set({ title: value });
              requestAnimationFrame(() => el.setSelectionRange(caret, caret));
            }
          }}
          className="field-sizing-content w-full resize-none bg-transparent text-[26px] leading-tight font-semibold tracking-tight outline-none placeholder:text-muted-foreground/50 disabled:opacity-100" />
        <StatusLine note={note} canRetry={ctx.canRetry(note.id)} onRetry={ctx.retry} />
        <div className="mt-2">
          <MarkdownEditor ref={editor} noteId={note.id} value={note.body} readOnly={trashed} autoFocus={focusOnOpen}
            placeholder={trashed ? "" : "Write, paste, or tap the mic"}
            onChange={(body) => set({ body })}
            onFocusChange={(f) => { setTyping(f); if (f) lastField.current = "body"; }}
            onLinkQuery={setLinkQuery}
            onHistory={setHist}
            onFormat={setFormat}
            preview={() => ({ readOnly: trashed, canLink: (t) => Boolean(resolveLink(ctx.lib, t)), open })} />
        </div>

        {threadsOf(ctx.lib, note).length > 0 && (
          <p className="mt-6 flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
            In threads:
            {threadsOf(ctx.lib, note).map((t) => (
              <button key={t.id} type="button" className="rounded-full bg-muted px-2.5 py-0.5 font-medium text-foreground" onClick={() => ctx.go({ kind: "topic", id: t.id })}>∿ {t.name}</button>
            ))}
          </p>
        )}
        <Linked ctx={ctx} title="Linked from" notes={linkedFrom(ctx.lib, note)} />
        <Linked ctx={ctx} title="Related, by the librarian" notes={relatedTo(ctx.lib, note)} />
        <p className="mt-8 text-xs text-muted-foreground">
          Edited {dayWord(note.updated_at)}, {timeOfDay(note.updated_at)}{note.voice && " · voice note"}
        </p>
      </div>

      {/* While typing: the toolbar above the keyboard, with [[ suggestions riding on top. */}
      {typing && !trashed && (
        <div className="fixed inset-x-0 z-10 border-t bg-background" style={{ bottom }}>
          {suggestions.length > 0 && (
            <div className="flex gap-2 overflow-x-auto border-b px-3 py-2 [scrollbar-width:none]">
              {suggestions.map((s) => (
                <button key={s} type="button" onPointerDown={(e) => e.preventDefault()} onClick={() => editor.current?.completeLink(s)}
                  className="shrink-0 rounded-full border px-3 py-1 text-sm"><Link2Icon className="mr-1 inline size-3.5" />{s}</button>
              ))}
            </div>
          )}
          <EditToolbar editor={editor} hist={hist} format={format} onRead={note.body.trim() ? () => setReading(true) : undefined} onDate={datedTitle} />
        </div>
      )}
      {reading && <Reader title={titleOf(ctx.lib, note)} body={note.body} onClose={() => setReading(false)} />}
      {!trashed && (
        <DictateButton fab cleanup onText={dictated} className="fixed right-4 z-20"
          style={{ bottom: `calc(${bottom} + ${typing ? 4.25 + (suggestions.length ? 3 : 0) : 1}rem)` }} />
      )}

      {sheet === "menu" && (
        <Sheet label="Note" onClose={close}>
          {trashed ? (
            <>
              <MenuRow icon={RotateCcwIcon} label="Restore" onClick={() => { set({ trashed_at: null }); close(); }} />
              <MenuRow icon={Trash2Icon} label="Delete for good" onClick={() => { if (confirm("Delete this note for good?")) { close(); onDeleteForever(); } }} />
            </>
          ) : (
            <>
              {note.body.trim() && <MenuRow icon={PlayIcon} label="Read it" onClick={() => { close(); setReading(true); }} />}
              <MenuRow icon={CopyIcon} label="Copy as Markdown" onClick={() => { void copy(ctx, noteAsMarkdown(note.title || meta?.title || "", note.body), "Note"); close(); }} />
              <MenuRow icon={DownloadIcon} label="Download .md" onClick={() => { const f = noteFile(titleOf(ctx.lib, note), note.body); download(f.name, f.text); close(); }} />
              <MenuRow icon={FolderInputIcon} label="Change topic" hint={ctx.online ? topic ?? undefined : "needs a connection"} disabled={!ctx.online} onClick={() => setSheet("topic")} />
              <MenuRow icon={HistoryIcon} label="Version history" onClick={() => setSheet("history")} />
              <MenuRow icon={note.archived ? ArchiveRestoreIcon : ArchiveIcon} label={note.archived ? "Unarchive" : "Archive"} onClick={() => { ctx.archive(latest.current); close(); ctx.back(); }} />
              <MenuRow icon={Trash2Icon} label="Move to Trash" onClick={() => { set({ trashed_at: new Date().toISOString() }); close(); ctx.back(); }} />
            </>
          )}
        </Sheet>
      )}
      {sheet === "history" && (
        <Sheet label="Version history" onClose={close}>
          <SheetTitle>Version history</SheetTitle>
          <Versions noteId={note.id} online={ctx.online} onRestore={async (id) => { if (await onRestore(id)) close(); }} />
        </Sheet>
      )}
      {sheet === "topic" && (
        <Sheet label="Change topic" onClose={close}>
          <SheetTitle hint="A topic you pick stays; the librarian leaves it alone.">Change topic</SheetTitle>
          {ctx.lib.topics.filter((t) => t.kind === "topic" && !t.archived).sort((a, b) => a.name.localeCompare(b.name)).map((t) => (
            <MenuRow key={t.id} icon={t.id === topicId ? CheckIcon : FolderInputIcon} label={t.name}
              onClick={async () => { close(); const why = await onChangeTopic(t.id); ctx.say(why ? `That didn't go through. ${why}` : `Moved to ${t.name}.`); }} />
          ))}
          <MenuRow icon={Link2Icon} label="Let the librarian decide" hint={meta?.topic_by === "librarian" ? "now" : undefined}
            onClick={async () => { close(); const why = await onChangeTopic(null); ctx.say(why ? `That didn't go through. ${why}` : "The librarian files it at the next tidy."); }} />
        </Sheet>
      )}
    </div>
  );
}

