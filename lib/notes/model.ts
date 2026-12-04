// Notes: the row shape and the pure rules the screens and the sync share. A note is Markdown: checklists are
// "- [ ]" lines inside the body. What the librarian works out (topics, its titles, links) sits beside the notes.
import { shownTitle } from "./librarian";

/** One row of `notes`, exactly as the phone writes it through save_notes(). Times are ISO strings. */
export type Note = {
  id: string;
  title: string;
  body: string;
  archived: boolean;
  trashed_at: string | null;
  voice: boolean;
  voice_text: string | null;
  status: "transcribing" | "queued" | "failed" | null;
  error: string | null;
  models: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
};

/** What the librarian knows about a note (`note_meta`). */
export type NoteMeta = { topic_id: string | null; topic_by: "librarian" | "you"; title: string; related: string[]; seen_at: string | null };

/** A topic (holds notes) or a thread (an idea across topics; its notes are its `sources`). */
export type Topic = {
  id: string; kind: "topic" | "thread"; name: string; summary: string; sources: string[]; summary_at: string | null;
  archived: boolean; updated_at: string; parent_id?: string | null;                 // a subtopic's topic (Upgrades C1)
};

/** Everything the Notes screens read: the notes, plus the librarian's work. */
export type Library = { notes: Note[]; meta: Map<string, NoteMeta>; topics: Topic[] };

export const TRASH_DAYS = 30;

export function blankNote(id: string, now: string, fields: Partial<Note> = {}): Note {
  return {
    id, title: "", body: "", archived: false, trashed_at: null, voice: false, voice_text: null, status: null,
    error: null, models: null, created_at: now, updated_at: now, ...fields,
  };
}

const iso = (t: string) => new Date(t).toISOString();

/** A row from Postgres (select or Realtime) in the phone's format: known fields only, times as toISOString(). */
export function fromRow(r: Note): Note {
  return blankNote(r.id, iso(r.created_at), {
    title: r.title ?? "", body: r.body ?? "", archived: Boolean(r.archived), trashed_at: r.trashed_at ? iso(r.trashed_at) : null,
    voice: Boolean(r.voice), voice_text: r.voice_text ?? null, status: r.status ?? null, error: r.error ?? null,
    models: r.models ?? null, updated_at: iso(r.updated_at),
  });
}

export const isEmpty = (n: Pick<Note, "title" | "body">) => !n.title.trim() && !n.body.trim();

/**
 * Dictated text put where the cursor is (replacing a selection), with a space on either side where the
 * neighbouring text needs one. One-line fields get the text on one line. Returns the new value and the
 * caret position just after the inserted words.
 */
export function insertAt(value: string, start: number, end: number, text: string, oneLine = false) {
  const words = oneLine ? text.replace(/\s+/g, " ").trim() : text.trim();
  const before = value.slice(0, start), after = value.slice(end);
  const pre = before && !/\s$/.test(before) ? " " : "";
  const post = after && !/^\s/.test(after) ? " " : "";
  return { value: before + pre + words + post + after, caret: (before + pre + words).length };
}

/**
 * The server's notes merged into this device's: a note still waiting in the outbox keeps the local copy,
 * otherwise the newer write wins. A note the server no longer has is gone (deleted on another device),
 * unless it is still waiting to be sent.
 */
export function merge(local: Note[], server: Note[], waiting: Set<string>): Note[] {
  const mine = new Map(local.map((n) => [n.id, n]));
  const out = server.map((s) => {
    const l = mine.get(s.id);
    return l && (waiting.has(s.id) || l.updated_at > s.updated_at) ? l : s;
  });
  const onServer = new Set(server.map((s) => s.id));
  return [...out, ...local.filter((l) => !onServer.has(l.id) && waiting.has(l.id))];
}

/** Notes whose days in the Trash are up. */
export const expired = (notes: Note[], now: Date) =>
  notes.filter((n) => n.trashed_at && Date.parse(n.trashed_at) < now.getTime() - TRASH_DAYS * 864e5);

// ---- Markdown checkboxes ----

const TASK = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+)\[([ xX])\]/;
const FENCE = /^\s*(```|~~~)/;

/** True when the note ends in checkbox lines, so Sakshi adds new items as unticked boxes (as apply_extraction does). */
export const isChecklist = (body: string) => TASK.test(body.trimEnd().split("\n").at(-1) ?? "");

/** Ticks or unticks the `index`-th checkbox (document order, skipping code blocks), the way the reading view counts them. */
export function toggleTask(body: string, index: number): string {
  let seen = -1, inCode = false;
  return body.split("\n").map((line) => {
    if (FENCE.test(line)) inCode = !inCode;
    if (inCode) return line;
    const m = TASK.exec(line);
    if (!m || ++seen !== index) return line;
    return `${m[1]}[${m[2] === " " ? "x" : " "}]${line.slice(m[0].length)}`;
  }).join("\n");
}

// ---- [[links]] ----

const WIKI = /\[\[([^\]\n]+)\]\]/g;

/** The titles a note links to with [[Title]], lower-cased. */
export const wikiTargets = (body: string) => [...body.matchAll(WIKI)].map((m) => m[1].trim().toLowerCase());

// ---- what each screen lists ----

const live = (n: Note) => !n.trashed_at && !n.archived;
const newest = (a: Note, b: Note) => b.created_at.localeCompare(a.created_at);
const edited = (a: Note, b: Note) => b.updated_at.localeCompare(a.updated_at);

export const titleOf = (lib: Library, n: Note) => shownTitle(n, lib.meta.get(n.id));

/** Notes the librarian hasn't read yet. */
export const isNew = (lib: Library, n: Note) => !lib.meta.get(n.id)?.seen_at;

const topicIds = (lib: Library) => new Set(lib.topics.filter((t) => t.kind === "topic" && !t.archived).map((t) => t.id));

export const newNotes = (lib: Library) => lib.notes.filter((n) => live(n) && isNew(lib, n)).sort(newest);

/** Read by the librarian but in no topic (a topic needs 3 notes), most recently edited first. */
export function otherNotes(lib: Library) {
  const topics = topicIds(lib);
  return lib.notes.filter((n) => {
    const t = lib.meta.get(n.id)?.topic_id;
    return live(n) && !isNew(lib, n) && !(t && topics.has(t));
  }).sort(edited);
}

/** A topic's notes, or a thread's (its sources), most recently edited first. */
export const notesIn = (lib: Library, topic: Topic) => lib.notes.filter((n) => live(n)
  && (topic.kind === "thread" ? topic.sources.includes(n.id) : lib.meta.get(n.id)?.topic_id === topic.id)).sort(edited);

/** Topics (or threads) with their note count and last edit, busiest first. */
export function shelves(lib: Library, kind: Topic["kind"] = "topic") {
  return lib.topics.filter((t) => t.kind === kind && !t.archived).map((topic) => {
    const notes = notesIn(lib, topic);
    return { topic, count: notes.length, last: notes[0]?.updated_at ?? topic.updated_at };
  }).filter((s) => s.count > 0).sort((a, b) => b.count - a.count || b.last.localeCompare(a.last));
}

export const archivedNotes = (lib: Library) => lib.notes.filter((n) => !n.trashed_at && n.archived).sort(edited);
export const trashedNotes = (lib: Library) => lib.notes.filter((n) => n.trashed_at).sort((a, b) => b.trashed_at!.localeCompare(a.trashed_at!));
/** Every note outside Archive and Trash, last edited first: Notes Home lists all of them, with nothing to expand. */
export const liveNotes = (lib: Library) => lib.notes.filter(live).sort(edited);
/** What you edited last, outside Archive and Trash: archiving keeps the front view to what's live (search still finds it). */
export const recentNotes = (lib: Library, count = 12) => liveNotes(lib).slice(0, count);

export type Outline = { topic: Topic; count: number; last: string; notes: Note[]; subtopics: Outline[] };

/**
 * Notes Home as an outline (Upgrades C1, like Workflowy): each top topic with its subtopics, then its own notes, busiest
 * first. `count` holds a topic's notes and its subtopics' notes; empty topics are left out. Threads and Other notes stay
 * where they were.
 */
export function outline(lib: Library): Outline[] {
  const live = lib.topics.filter((t) => t.kind === "topic" && !t.archived);
  const ids = new Set(live.map((t) => t.id));
  const node = (topic: Topic, depth = 0): Outline => {                // depth: a stored loop can't recurse for ever
    const subtopics = depth > 4 ? [] : live.filter((t) => t.parent_id === topic.id).map((t) => node(t, depth + 1)).filter((s) => s.count > 0).sort(busiest);
    const notes = notesIn(lib, topic);
    const last = [notes[0]?.updated_at ?? topic.updated_at, ...subtopics.map((s) => s.last)].sort().at(-1)!;
    return { topic, notes, subtopics, last, count: notes.length + subtopics.reduce((n, s) => n + s.count, 0) };
  };
  return live.filter((t) => !t.parent_id || !ids.has(t.parent_id)).map((t) => node(t)).filter((o) => o.count > 0).sort(busiest);
}
const busiest = (a: Outline, b: Outline) => b.count - a.count || b.last.localeCompare(a.last);

/**
 * Notes Home's map, a tree (his ask, 31 Oct: "category, subcategory, subcategory, then notes"): New (not read by the
 * librarian, no topic yet), then topics busiest first, each with its subtopics (any depth) before its own notes, then
 * threads and Other notes. Every live note is on it, each list last edited first. A top topic's colour
 * (`--series-1`…`7`) follows its name A to Z among the top topics, so it keeps it; its subtopics share it. 0 = none.
 */
export type Branch = { kind: "new" | "topic" | "thread" | "other"; name: string; topic: Topic | null; notes: Note[]; subtopics: Branch[]; count: number; color: number };

export function mapBranches(lib: Library): Branch[] {
  const tree = outline(lib);
  const names = tree.map((o) => o.topic.name.toLowerCase()).sort();
  const filed = new Set(lib.topics.flatMap((t) => notesIn(lib, t).map((n) => n.id)));
  const fresh = newNotes(lib).filter((n) => !filed.has(n.id)).sort(edited);
  const other = otherNotes(lib);
  const flat = (kind: Branch["kind"], name: string, topic: Topic | null, notes: Note[]): Branch => ({ kind, name, topic, notes, subtopics: [], count: notes.length, color: 0 });
  const branch = (o: Outline, color: number): Branch => ({
    kind: "topic", name: o.topic.name, topic: o.topic, notes: o.notes, subtopics: o.subtopics.map((s) => branch(s, color)), count: o.count, color,
  });
  return [
    ...(fresh.length ? [flat("new", "New", null, fresh)] : []),
    ...tree.map((o) => branch(o, (names.indexOf(o.topic.name.toLowerCase()) % 7) + 1)),
    ...shelves(lib, "thread").map((s) => flat("thread", s.topic.name, s.topic, notesIn(lib, s.topic))),
    ...(other.length ? [flat("other", "Other notes", null, other)] : []),
  ];
}

/**
 * Notes tied to this one, for the map's strings: its [[links]] either way, the librarian's related notes either way,
 * and notes sharing a thread with it. Live notes only, each once, the strongest tie kept (link, related, thread).
 */
export function connectionsOf(lib: Library, note: Note): { note: Note; kind: "link" | "related" | "thread" }[] {
  const found = new Map<string, { note: Note; kind: "link" | "related" | "thread" }>();
  const add = (n: Note | undefined, kind: "link" | "related" | "thread") => {
    if (n && n.id !== note.id && live(n) && !found.has(n.id)) found.set(n.id, { note: n, kind });
  };
  for (const t of wikiTargets(note.body)) {
    const to = resolveLink(lib, t);
    if (to && "note" in to) add(to.note, "link");
  }
  linkedFrom(lib, note).forEach((n) => add(n, "link"));
  relatedTo(lib, note).forEach((n) => add(n, "related"));
  lib.notes.filter((n) => lib.meta.get(n.id)?.related.includes(note.id)).forEach((n) => add(n, "related"));
  threadsOf(lib, note).forEach((t) => t.sources.forEach((id) => add(lib.notes.find((n) => n.id === id), "thread")));
  return [...found.values()];
}

/** The words of a search, lower-cased. */
export const searchWords = (query: string) => query.trim().toLowerCase().split(/\s+/).filter(Boolean);

/**
 * Search: every word, in any order, in a note's title or text, the librarian's titles and topic summaries included;
 * never the Trash. Notes whose title holds every word come first, then by last edit.
 */
export function search(lib: Library, query: string) {
  const words = searchWords(query);
  if (!words.length) return { topics: [], notes: [] };
  const all = (text: string) => { const t = text.toLowerCase(); return words.every((w) => t.includes(w)); };
  const titled = (n: Note) => all(`${titleOf(lib, n)}\n${n.title}`);
  return {
    topics: lib.topics.filter((t) => !t.archived && all(`${t.name}\n${t.summary}`)),
    notes: lib.notes.filter((n) => !n.trashed_at && all(`${titleOf(lib, n)}\n${n.title}\n${n.body}`))
      .sort((a, b) => Number(titled(b)) - Number(titled(a)) || edited(a, b)),
  };
}

const LINE_MARKS = /^\s*(#{1,6}\s+|>\s*|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/;

/**
 * The line of a note's text that holds the most of the searched words, without its Markdown marks, cut to about
 * `max` characters around the first word found. Null when no line has any (the title matched).
 */
export function matchLine(body: string, words: string[], max = 110): string | null {
  let best = "", score = 0;
  for (const raw of body.split("\n")) {
    const line = raw.replace(LINE_MARKS, "").replace(/\*\*|__|`|\[\[|\]\]/g, "").trim();
    const found = words.filter((w) => line.toLowerCase().includes(w)).length;
    if (found > score) [best, score] = [line, found];
  }
  if (!score) return null;
  if (best.length <= max) return best;
  const first = Math.min(...words.map((w) => best.toLowerCase().indexOf(w)).filter((i) => i >= 0));
  const start = Math.max(0, Math.min(first - 30, best.length - max));
  return `${start > 0 ? "…" : ""}${best.slice(start, start + max).trim()}${start + max < best.length ? "…" : ""}`;
}

/** The note or topic a [[Title]] points to: a note by its shown title first, then a topic by name. */
export function resolveLink(lib: Library, title: string): { note: Note } | { topic: Topic } | null {
  const t = title.trim().toLowerCase();
  const note = lib.notes.find((n) => !n.trashed_at && titleOf(lib, n).toLowerCase() === t);
  if (note) return { note };
  const topic = lib.topics.find((x) => !x.archived && x.name.toLowerCase() === t);
  return topic ? { topic } : null;
}

/** Notes that link here with [[this note's title]]. */
export function linkedFrom(lib: Library, note: Note) {
  const me = titleOf(lib, note).toLowerCase();
  return me ? lib.notes.filter((n) => n.id !== note.id && !n.trashed_at && wikiTargets(n.body).includes(me)).sort(edited) : [];
}

/** The librarian's related notes for this one, outside the Trash. */
export const relatedTo = (lib: Library, note: Note) =>
  (lib.meta.get(note.id)?.related ?? []).map((id) => lib.notes.find((n) => n.id === id)).filter((n): n is Note => Boolean(n && !n.trashed_at));

/** Threads this note belongs to. */
export const threadsOf = (lib: Library, note: Note) => lib.topics.filter((t) => t.kind === "thread" && !t.archived && t.sources.includes(note.id));

/** Suggestions for a [[ being typed: note titles and topic names containing the text, best first. */
export function linkSuggestions(lib: Library, typed: string, exceptId: string, count = 5): string[] {
  const q = typed.trim().toLowerCase();
  const names = [
    ...lib.notes.filter((n) => n.id !== exceptId && !n.trashed_at).sort(edited).map((n) => titleOf(lib, n)),
    ...lib.topics.filter((t) => !t.archived).map((t) => t.name),
  ].filter((s, i, all) => s && all.indexOf(s) === i);
  const hits = q ? names.filter((s) => s.toLowerCase().includes(q)) : names;
  return hits.sort((a, b) => Number(!a.toLowerCase().startsWith(q)) - Number(!b.toLowerCase().startsWith(q))).slice(0, count);
}

// ---- [[ while typing ----

/** The text typed after an unclosed [[ just before the caret, or null when the caret isn't inside one. */
export function typedLink(value: string, caret: number): string | null {
  const m = /\[\[([^\]\n]{0,60})$/.exec(value.slice(0, caret));
  return m ? m[1] : null;
}

/** Finishes the [[ being typed as [[Title]] and puts the caret after it. */
export function completeLink(value: string, caret: number, title: string) {
  const open = value.lastIndexOf("[[", caret);
  const rest = value.slice(caret).replace(/^[^\]\n]*\]\]/, "");     // a closing ]] already there is replaced
  const before = `${value.slice(0, open)}[[${title}]]`;
  return { value: before + rest, caret: before.length };
}
