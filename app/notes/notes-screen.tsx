"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import { ArchiveIcon, AudioLinesIcon, FileUpIcon, LibraryIcon, Trash2Icon } from "lucide-react";
import { fromFile } from "@/lib/notes/markdown";
import { blankNote, isEmpty, trashedNotes, type Library, type Note } from "@/lib/notes/model";
import { HomeView, ListView, MapScreen, SearchView, type Ctx } from "./home";
import { warmEditor } from "./editor/markdown-editor";
import { NotePage } from "./note-page";
import { MergesCard } from "./merges-card";
import { SortCard } from "./sort-card";
import { TidySheet } from "./tidy-sheet";
import { TopicPage } from "./topic-page";
import { Header, MenuRow, Sheet } from "./ui";
import { useLibrarian } from "./use-librarian";
import { LAPTOP } from "./home-view";
import { useNav } from "./use-nav";
import { useNotes } from "./use-notes";
import { ProfileDialog, RecorderSheet } from "./voice-sheets";

// The laptop layout (Tailwind's lg). Only the layout in use is built: building the other one too, hidden by CSS, made
// every keystroke on the phone re-render a list of every note and a second map (2026-10-20).
// LAPTOP lives in ./home-view, so the bottom bar can ask it too.
const onLaptop = () => matchMedia(LAPTOP).matches;
const watchLaptop = (cb: () => void) => {
  const q = matchMedia(LAPTOP);
  q.addEventListener("change", cb);
  return () => q.removeEventListener("change", cb);
};

/**
 * Notes mode: capture with no decisions; the librarian (/note-lib in Claude Code) organizes. Every screen lives on
 * this one page (lib/notes/place.ts), so all of it opens offline. On the laptop, Home stays in a sidebar.
 */
export function NotesScreen() {
  const n = useNotes();
  const lib = useLibrarian();
  const { place, go, back } = useNav();
  const laptop = useSyncExternalStore(watchLaptop, onLaptop, () => false);
  useEffect(warmEditor, []);
  const [draft, setDraft] = useState<Note | null>(null);          // a new note, kept once it has something in it
  const [sheet, setSheet] = useState<"menu" | "tidy" | "profile" | null>(null);
  const [recording, setRecording] = useState(false);
  const [undo, setUndo] = useState<{ text: string; run: () => void } | null>(null);
  const files = useRef<HTMLInputElement>(null);
  useEffect(() => {                                              // the toast goes after 5 s; a new one starts the clock again
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), 5000);
    return () => clearTimeout(t);
  }, [undo]);

  // One tap or one swipe, like Keep; the toast's Undo puts it back. Works offline like any change.
  const archive = (shown: Note) => {
    const note = n.latest(shown.id) ?? shown;
    n.save({ ...note, archived: !note.archived });
    setUndo({ text: note.archived ? "Unarchived" : "Archived", run: () => n.save({ ...(n.latest(note.id) ?? note), archived: note.archived }) });
  };

  const library: Library = { notes: n.notes, meta: lib.meta, topics: lib.topics };
  const ctx: Ctx = {
    lib: library, online: n.online, waiting: n.waiting, go, back, archive,
    canRetry: (id) => n.onDevice.has(id), retry: n.retry, say: n.setMessage,
    topicName: (id) => (id ? lib.topics.find((t) => t.id === id && !t.archived)?.name ?? null : null),
  };

  // Leaving a voice note after fixing its transcript teaches the voice profile (spellings for every mic).
  const noteId = place.kind === "note" ? place.id : null;
  const learnFrom = n.learnFrom;
  useEffect(() => () => { if (noteId) void learnFrom(noteId); }, [noteId, learnFrom]);
  // Laptop: whatever opens beside the sidebar starts at its top, however far the page was scrolled before.
  const opened = place.kind === "note" || place.kind === "topic" ? place.id : place.kind;
  useEffect(() => { if (laptop) window.scrollTo(0, 0); }, [laptop, opened]);

  const write = () => {
    const d = blankNote(crypto.randomUUID(), new Date().toISOString());
    setDraft(d);
    go({ kind: "note", id: d.id, edit: true });
  };
  // Laid over the newest copy (n.latest), never the last one rendered: React can render a keystroke late on the phone.
  const change = (id: string, fields: Partial<Note>) => {
    const saved = n.latest(id);
    const next = { ...(saved ?? draft!), ...fields };
    if (saved || !isEmpty(next)) n.save(next);
    else setDraft(next);
  };
  const importFiles = async (list: FileList | null) => {
    const picked = [...(list ?? [])];
    for (const f of picked) {
      const { title, body } = fromFile(f.name, await f.text());
      const now = new Date().toISOString();
      n.save(blankNote(crypto.randomUUID(), now, { title, body }));
    }
    if (picked.length) n.setMessage(`Imported ${picked.length} ${picked.length === 1 ? "note" : "notes"} into New.`);
    if (files.current) files.current.value = "";
  };
  const undoTidy = async () => {
    if (!confirm("Undo this tidy? Its titles, topics, links and summaries are taken back, and merged notes come apart again.")) return;
    setSheet(null);
    const why = await lib.undo();
    n.setMessage(why ? `The tidy wasn't undone. ${why}` : "Tidy undone.");
  };

  const homeProps = {
    ctx, onMenu: () => setSheet("menu"), onWrite: write, onTalk: () => setRecording(true),
    children: <><MergesCard merges={lib.merges} review={lib.reviewMerge} /><SortCard asks={lib.asks} sortDay={lib.sortDay} answer={lib.answer} /></>,
  };
  const message = n.message && (
    <button type="button" role="alert" onClick={() => n.setMessage(null)} className="mx-4 mt-2 block w-[calc(100%-2rem)] rounded-xl bg-muted px-3 py-2 text-left text-sm">
      {n.message}
    </button>
  );

  let main: React.ReactNode;
  if (place.kind === "note") {
    const note = n.notes.find((x) => x.id === place.id) ?? (draft?.id === place.id ? draft : null);
    main = note ? (
      <NotePage key={note.id} ctx={ctx} note={note} focusOnOpen={Boolean(place.edit)} onChange={(fields) => change(note.id, fields)}
        onRestore={n.restoreVersion} onDeleteForever={() => { n.remove(note.id); back(); }} onChangeTopic={(t) => lib.changeTopic(note.id, t)} />
    ) : (
      <div><Header crumb="Notes" onBack={back} /><p className="px-5 pt-8 text-center text-muted-foreground">{n.loaded ? "This note isn't here anymore." : "Loading…"}</p></div>
    );
  } else if (place.kind === "topic") {
    const topic = lib.topics.find((t) => t.id === place.id);
    main = topic ? <TopicPage ctx={ctx} topic={topic} /> : (
      <div><Header crumb="Notes" onBack={back} /><p className="px-5 pt-8 text-center text-muted-foreground">This topic isn&apos;t here anymore.</p></div>
    );
  } else if (place.kind === "topics") main = <MapScreen ctx={ctx} />;
  else if (place.kind === "search") main = <SearchView ctx={ctx} />;
  else if (place.kind !== "home") {
    main = <ListView ctx={ctx} kind={place.kind} onEmptyTrash={() => trashedNotes(library).forEach((x) => n.remove(x.id))} />;
  }

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col lg:grid lg:grid-cols-[22rem_minmax(0,1fr)]">
      {/* Laptop: Home is the sidebar, the screen you opened sits beside it. Phone: one screen at a time. */}
      {laptop && (
        <aside className="lg:sticky lg:top-0 lg:max-h-[calc(100dvh-4.5rem)] lg:self-start lg:overflow-y-auto lg:overscroll-contain lg:border-r">
          <HomeView {...homeProps} docked={false} />
        </aside>
      )}
      <div className={cn("mx-auto w-full min-w-0", place.kind === "home" ? "lg:max-w-4xl" : "max-w-2xl")}>
        {message}
        {/* Nothing until the notes are known: "Notes you add appear here" over a full Hive looked broken (2 Nov). */}
        {place.kind === "home" ? (!n.loaded && !n.notes.length ? null : laptop ? <MapScreen ctx={ctx} bare /> : <HomeView {...homeProps} />) : main}
      </div>

      <input ref={files} type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" multiple hidden onChange={(e) => void importFiles(e.target.files)} />
      {sheet === "menu" && (
        <Sheet label="Notes menu" onClose={() => setSheet(null)}>
          <MenuRow icon={ArchiveIcon} label="Archive" hint={String(library.notes.filter((x) => x.archived && !x.trashed_at).length || "")} onClick={() => { setSheet(null); go({ kind: "archive" }); }} />
          <MenuRow icon={Trash2Icon} label="Trash" hint="kept 30 days" onClick={() => { setSheet(null); go({ kind: "trash" }); }} />
          <MenuRow icon={FileUpIcon} label="Import .md files" onClick={() => { setSheet(null); files.current?.click(); }} />
          <MenuRow icon={AudioLinesIcon} label="Voice profile" onClick={() => setSheet("profile")} />
          {lib.run && <MenuRow icon={LibraryIcon} label="Last tidy" onClick={() => setSheet("tidy")} />}
        </Sheet>
      )}
      {sheet === "tidy" && lib.run && <TidySheet ctx={ctx} run={lib.run} onUndo={() => void undoTidy()} onClose={() => setSheet(null)} />}
      {sheet === "profile" && <ProfileDialog online={n.online} onClose={() => setSheet(null)} />}
      {recording && <RecorderSheet onDone={(blob) => { setRecording(false); if (blob) void n.addRecording(blob, {}); }} />}
      {undo && (
        <div role="status" className="fixed inset-x-4 bottom-[calc(8.5rem+env(safe-area-inset-bottom))] z-20 mx-auto flex max-w-md items-center justify-between gap-3 rounded-xl bg-foreground px-4 py-3 text-sm text-background shadow-lg lg:inset-x-auto lg:bottom-6 lg:left-6 lg:w-80">
          <span>{undo.text}</span>
          <button type="button" className="font-semibold underline" onClick={() => { undo.run(); setUndo(null); }}>Undo</button>
        </div>
      )}
    </main>
  );
}
