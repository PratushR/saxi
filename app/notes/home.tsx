"use client";

import { useState } from "react";
import { ChevronRightIcon, ClockIcon, CloudOffIcon, EllipsisIcon, ListTreeIcon, MicIcon, SearchIcon, WaypointsIcon, XIcon } from "lucide-react";
import {
  archivedNotes, liveNotes, newNotes, otherNotes, recentNotes, search, searchWords, shelves, trashedNotes, TRASH_DAYS, type Library, type Note,
} from "@/lib/notes/model";
import type { Place } from "@/lib/notes/place";
import { cn } from "@/lib/utils";
import { useHomeView } from "./home-view";
import { MapView } from "./map";
import { OutlineView } from "./outline";
import { Header, IconButton, NoteRow, Section, TopicRow } from "./ui";

/** What every Notes screen gets from the shell. */
export type Ctx = {
  lib: Library;
  online: boolean;
  waiting: number;
  go: (place: Place, replace?: boolean) => void;
  back: () => void;
  canRetry: (id: string) => boolean;
  retry: () => void;
  topicName: (id: string | null | undefined) => string | null;
  say: (message: string | null) => void;
  archive: (note: Note) => void;                     // archive, or bring back from Archive; with Undo
};

const openNote = (ctx: Ctx, n: Note) => () => ctx.go({ kind: "note", id: n.id });
const rows = (ctx: Ctx, notes: Note[], withTopic = false, match?: string[]) => notes.map((n) => (
  <NoteRow key={n.id} lib={ctx.lib} note={n} onOpen={openNote(ctx, n)} onArchive={n.trashed_at ? undefined : () => ctx.archive(n)} canRetry={ctx.canRetry(n.id)} onRetry={ctx.retry}
    topic={withTopic ? ctx.topicName(ctx.lib.meta.get(n.id)?.topic_id) : null} match={match} />
));

/** "Write or talk…" and the mic. Fixed above the bottom bar on the phone; at the top of the sidebar on the laptop. */
export function CaptureBar({ onWrite, onTalk, docked = true }: { onWrite: () => void; onTalk: () => void; docked?: boolean }) {
  return (
    <div className={cn(docked ? "fixed inset-x-0 bottom-[calc(61px+env(safe-area-inset-bottom))] z-10 border-t bg-background px-3 py-2" : "px-4 pt-1 pb-2")}>
      <div className="mx-auto flex max-w-2xl items-center gap-2.5">
        <button type="button" onClick={onWrite} className="h-12 flex-1 rounded-2xl bg-muted px-4 text-left text-[15px] text-muted-foreground">
          Write or talk…
        </button>
        <button type="button" aria-label="New voice note" onClick={onTalk}
          className="grid h-12 w-14 place-items-center rounded-2xl bg-primary text-primary-foreground shadow-lg shadow-primary/25">
          <MicIcon className="size-6" />
        </button>
      </div>
    </div>
  );
}

/**
 * Home. On the phone, the outline (topics, subtopics, notes), the map, or every note last edited first, switched from
 * the header and remembered on the phone. On the laptop (`docked` false) this is the sidebar: the outline or the list
 * (his ask, 31 Oct: the outline was missing there), with the map beside it; its map button goes back there.
 */
export function HomeView({ ctx, onMenu, onWrite, onTalk, docked = true, children }: {
  ctx: Ctx; onMenu: () => void; onWrite: () => void; onTalk: () => void; docked?: boolean; children?: React.ReactNode;
}) {
  const [view, setView] = useHomeView();
  const shown = docked ? view : view === "list" ? "list" : "outline";
  const notes = liveNotes(ctx.lib);
  return (
    <div className={cn(docked && "pb-24")}>
      <header className="flex h-14 items-center gap-0.5 pr-1.5 pl-5">
        <h1 className="flex-1 text-2xl font-semibold tracking-tight">Notes</h1>
        {(!ctx.online || ctx.waiting > 0) && (
          <span title={ctx.online ? "Saving…" : "Offline: changes sync when you're back online"} className="p-2 text-muted-foreground">
            <CloudOffIcon aria-label={ctx.online ? "Not synced yet" : "Offline"} className="size-5" />
          </span>
        )}
        {shown !== "outline" && <IconButton label="Outline" onClick={() => setView("outline")}><ListTreeIcon /></IconButton>}
        {shown !== "list" && <IconButton label="Recent first" onClick={() => setView("list")}><ClockIcon /></IconButton>}
        {shown !== "map" && <IconButton label="Map" onClick={() => (docked ? setView("map") : ctx.go({ kind: "home" }))}><WaypointsIcon /></IconButton>}
        <IconButton label="Search" onClick={() => ctx.go({ kind: "search" })}><SearchIcon /></IconButton>
        <IconButton label="More" onClick={onMenu}><EllipsisIcon /></IconButton>
      </header>
      {!docked && <CaptureBar onWrite={onWrite} onTalk={onTalk} docked={false} />}
      {children}

      {shown === "outline" ? <OutlineView ctx={ctx} /> : shown === "map" ? <MapView ctx={ctx} /> : (
        <>
          {notes.length > 0 && <Section className="pt-1">{rows(ctx, notes, true)}</Section>}
          {!notes.length && <p className="px-5 pt-[12vh] text-center text-lg text-muted-foreground">Notes you add appear here.</p>}
        </>
      )}
      {docked && <CaptureBar onWrite={onWrite} onTalk={onTalk} />}
    </div>
  );
}

/** New, Other notes, Archive or Trash, in full. */
export function ListView({ ctx, kind, onEmptyTrash }: { ctx: Ctx; kind: "new" | "other" | "archive" | "trash"; onEmptyTrash: () => void }) {
  const notes = { new: newNotes, other: otherNotes, archive: archivedNotes, trash: trashedNotes }[kind](ctx.lib);
  const title = { new: "New", other: "Other notes", archive: "Archive", trash: "Trash" }[kind];
  const empty = { new: "Nothing new. Write or talk, and it lands here.", other: "Nothing here.", archive: "Archived notes appear here.", trash: "Nothing in Trash." }[kind];
  return (
    <div className="pb-24">
      <Header crumb="Notes" onBack={ctx.back} />
      <h1 className="px-5 text-[26px] font-semibold tracking-tight">{title}</h1>
      {kind === "other" && <p className="px-5 pt-1 text-sm text-muted-foreground">Read by the librarian; not enough on their subject for a topic yet.</p>}
      {kind === "trash" && notes.length > 0 && (
        <p className="px-5 pt-1 text-sm text-muted-foreground">
          Deleted after {TRASH_DAYS} days.{" "}
          <button type="button" className="font-medium text-foreground underline underline-offset-2"
            onClick={() => { if (confirm("Empty Trash? Its notes are deleted for good.")) onEmptyTrash(); }}>Empty Trash</button>
        </p>
      )}
      <Section className="pt-3">{notes.length ? rows(ctx, notes, kind !== "new") : <p className="py-4 text-muted-foreground">{empty}</p>}</Section>
    </div>
  );
}

/** The map on a screen of its own: the laptop's Home beside the list (`bare`: no back button), or an old Topics address. */
export function MapScreen({ ctx, bare = false }: { ctx: Ctx; bare?: boolean }) {
  return (
    <div className="pb-24">
      {bare ? <div className="h-6" /> : <Header crumb="Notes" onBack={ctx.back} />}
      <MapView ctx={ctx} />
    </div>
  );
}

/** Search as you type, every word in any order: topics (and their summaries) and notes, each with the line that matched. Empty, it shows what you edited last. */
export function SearchView({ ctx }: { ctx: Ctx }) {
  const [query, setQuery] = useState("");
  const found = search(ctx.lib, query);
  const words = searchWords(query);
  return (
    <div className="pb-24">
      <div className="flex items-center gap-1 px-1.5 py-2">
        <IconButton label="Back" onClick={ctx.back}><ChevronRightIcon className="rotate-180" /></IconButton>
        <label className="flex h-12 min-w-0 flex-1 items-center gap-2 rounded-2xl bg-muted px-4">
          <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
          <input type="search" autoFocus placeholder="Search notes and topics" value={query} onChange={(e) => setQuery(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground" />
          {query && <button type="button" aria-label="Clear" onClick={() => setQuery("")}><XIcon className="size-4 text-muted-foreground" /></button>}
        </label>
      </div>
      {!query.trim() && <Section title="Recent">{rows(ctx, recentNotes(ctx.lib), true)}</Section>}
      {found.topics.length > 0 && (
        <Section title="Topics">
          {found.topics.map((t) => <TopicRow key={t.id} thread={t.kind === "thread"} name={t.name} count={shelvesCount(ctx, t.id)} last={t.updated_at} onOpen={() => ctx.go({ kind: "topic", id: t.id })} />)}
        </Section>
      )}
      {found.notes.length > 0 && <Section title="Notes" count={found.notes.length}>{rows(ctx, found.notes, true, words)}</Section>}
      {query.trim() && !found.notes.length && !found.topics.length && <p className="px-5 pt-8 text-center text-muted-foreground">Nothing matches “{query.trim()}”.</p>}
    </div>
  );
}

const shelvesCount = (ctx: Ctx, id: string) =>
  [...shelves(ctx.lib), ...shelves(ctx.lib, "thread")].find((s) => s.topic.id === id)?.count ?? 0;
