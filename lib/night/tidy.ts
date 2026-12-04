// The librarian's reading and checking, for any user: tools/notes-pull.ts and tools/notes-apply.ts (the owner's Claude
// routine, workflows/note-lib.md) and the in-app night run (lib/night/steps.ts) share these.
import type { SupabaseClient } from "@supabase/supabase-js";
import { fillerDropped, formatProblem, Plan, shownTitle } from "@/lib/notes/librarian";
import { isChecklist } from "@/lib/notes/model";
import { localDay } from "@/lib/time";

type Meta = { note_id: string; topic_id: string | null; topic_by: string; title: string; related: string[]; seen_at: string | null };
type Row = {
  id: string; title: string; body: string; archived: boolean; voice: boolean;
  status: string | null; created_at: string; updated_at: string;
};

const words = (s: string) => (s.match(/[\p{L}\p{N}]+/gu) ?? []).length;
export const longestParagraph = (s: string) => Math.max(0, ...s.split(/\n\s*\n/).map(words));

/**
 * Everything the librarian reads: the topics, every new or changed note in full (`all`: every note), a one-line index
 * of the rest, and the walls of text not given shape yet. `ids`: only those notes, in full.
 */
export async function pullNotes(db: SupabaseClient, userId: string, opts: { all?: boolean } = {}) {
  // ponytail: one select per table (PostgREST returns at most 1,000 rows); page these past ~1,000 notes.
  const [notes, metas, topics, run, projects] = await Promise.all([
    db.from("notes").select("id, title, body, archived, voice, status, created_at, updated_at")
      .eq("user_id", userId).is("trashed_at", null).order("updated_at", { ascending: false }),
    db.from("note_meta").select("note_id, topic_id, topic_by, title, related, seen_at").eq("user_id", userId),
    db.from("note_topics").select("id, kind, name, parent_id, summary, sources, summary_at, archived").eq("user_id", userId).order("name"),
    db.from("librarian_runs").select("id, ran_at, undone_at").eq("user_id", userId).order("ran_at", { ascending: false }).limit(1),
    db.from("projects").select("name").eq("user_id", userId).eq("status", "active").order("name"),
  ]);
  for (const r of [notes, metas, topics, run, projects]) if (r.error) throw r.error;

  const rows = (notes.data ?? []) as Row[];
  const meta = new Map(((metas.data ?? []) as Meta[]).map((m) => [m.note_id, m]));
  const topicName = new Map((topics.data ?? []).map((t) => [t.id as string, t.name as string]));
  const live = new Set(rows.map((n) => n.id));
  const full = (n: Row) => {
    const m = meta.get(n.id);
    return {
      id: n.id, title: n.title, text: n.body, checklist: isChecklist(n.body), archived: n.archived, voice: n.voice,
      created_at: n.created_at, updated_at: n.updated_at,
      meta: m ? {
        title: m.title, topic_id: m.topic_id, topic: m.topic_id ? topicName.get(m.topic_id) ?? null : null, topic_by: m.topic_by,
        related: m.related.filter((r) => live.has(r)), seen_at: m.seen_at,
      } : null,
    };
  };

  // Still transcribing, or nothing in it yet: left for the next tidy.
  const waiting = rows.filter((n) => n.status || !(n.title.trim() || n.body.trim()));
  const ready = rows.filter((n) => !waiting.includes(n));
  const isChanged = (n: Row) => {
    const seen = meta.get(n.id)?.seen_at;
    return Boolean(opts.all) || !seen || Date.parse(n.updated_at) > Date.parse(seen);
  };
  const changed = ready.filter(isChanged);
  const index = ready.filter((n) => !isChanged(n)).map((n) => {
    const m = meta.get(n.id);
    return {
      id: n.id, title: shownTitle(n, m), topic: m?.topic_id ? topicName.get(m.topic_id) ?? null : null,
      gist: n.body.replace(/\s+/g, " ").trim().slice(0, 120), updated: localDay(new Date(n.updated_at)), archived: n.archived,
    };
  });
  // A topic's size is its live notes (his ask, 14 Nov): an archived note keeps its topic as a label (Archive shows it;
  // restored, it goes back) but no longer counts toward the 3-note minimum or a branch's 3–6.
  const filedIn = (id: string, archived: boolean) => ready.filter((n) => n.archived === archived && meta.get(n.id)?.topic_id === id).length;
  const archivedIds = new Set(ready.filter((n) => n.archived).map((n) => n.id));

  return {
    pull: {
      pulled_at: new Date().toISOString(),
      last_run: run.data?.[0] ?? null,
      projects: (projects.data ?? []).map((p) => p.name as string),        // topic names to reuse when they match
      topics: (topics.data ?? []).map((t) => {
        const sources = (t.sources as string[]).filter((s) => live.has(s));
        return {
          ...t, sources, notes: filedIn(t.id, false), archived_notes: filedIn(t.id, true),
          // Notes the summary cites that are archived now: their points belong under Settled, never Open.
          archived_sources: sources.filter((s) => archivedIds.has(s)),
        };
      }),
      changed: changed.map(full),
      // Walls of text not given shape yet (a paragraph over 150 words), longest first: the night run formats a few each
      // time, /note-lib format all of them. Changed notes are in `changed` already.
      unformatted: ready.filter((n) => !isChanged(n) && longestParagraph(n.body) > 150)
        .sort((a, b) => longestParagraph(b.body) - longestParagraph(a.body))
        .map((n) => ({ id: n.id, title: shownTitle(n, meta.get(n.id)), words: words(n.body), longest_paragraph: longestParagraph(n.body) })),
      index,
    },
    waiting: waiting.length,
    /** Those notes in full (older notes that look related). */
    full: (ids: string[]) => rows.filter((n) => ids.includes(n.id)).map(full),
  };
}
export type NotesPull = Awaited<ReturnType<typeof pullNotes>>["pull"];

type TopicSize = { id: string; kind: string; archived: boolean; parent_id: string | null; notes: number; sources: string[]; archived_sources: string[] };

/**
 * Topics and threads with no live note left: a topic counts its subtopics' notes too, a thread its sources that aren't
 * archived. Archiving one changes nothing on screen (the app shows no empty topic), so it's done without asking
 * (his yes, 14 Nov); its summary stays with it for when a note comes back.
 */
export function emptyTopics(topics: TopicSize[]): string[] {
  const live = topics.filter((t) => !t.archived);
  const size = (t: TopicSize, depth = 0): number => t.kind === "thread"
    ? t.sources.length - t.archived_sources.length
    : t.notes + (depth > 4 ? 0 : live.filter((c) => c.parent_id === t.id && c.kind === "topic").reduce((n, c) => n + size(c, depth + 1), 0));
  return live.filter((t) => size(t) === 0).map((t) => t.id);
}

/** Archives the user's empty topics and threads as one tidy (Undo from the app). Returns their names. */
export async function archiveEmptyTopics(db: SupabaseClient, userId: string): Promise<string[]> {
  const { pull } = await pullNotes(db, userId);
  const ids = emptyTopics(pull.topics as TopicSize[]);
  if (!ids.length) return [];
  const { error } = await db.rpc("apply_librarian_plan", {
    p_user: userId, p_plan: { meta: { workflow: "empty topics", model: "rule" }, ops: ids.map((topic) => ({ op: "archive_topic", topic })) },
  });
  if (error) throw error;
  return pull.topics.filter((t) => ids.includes(t.id)).map((t) => t.name as string);
}

export const pairKey = (a: string, b: string) => [a, b].sort().join(":");

/** The user's notes and topics as they are now, for checking a plan against. */
export async function notesState(db: SupabaseClient, userId: string) {
  const [notes, metas, topics, undone] = await Promise.all([
    db.from("notes").select("id, title, body, trashed_at, updated_at").eq("user_id", userId),
    db.from("note_meta").select("note_id, title").eq("user_id", userId),
    db.from("note_topics").select("id, name, parent_id").eq("user_id", userId),
    db.from("note_merges").select("into_id, from_id").eq("user_id", userId).eq("answer", "undo"),
  ]);
  for (const r of [notes, metas, topics, undone]) if (r.error) throw r.error;
  return {
    /** Pairs of notes whose merge was undone (the Wednesday card, or the whole tidy): never merged again. */
    undoneMerges: new Set((undone.data ?? []).map((m) => pairKey(m.into_id as string, m.from_id as string))),
    notes: new Map((notes.data ?? []).map((n) => [n.id as string, n as { id: string; title: string; body: string; trashed_at: string | null; updated_at: string }])),
    metaTitle: new Map((metas.data ?? []).map((m) => [m.note_id as string, { title: m.title as string }])),
    topics: new Map((topics.data ?? []).map((t) => [t.id as string, { name: t.name as string, parent: (t.parent_id as string | null) ?? "" }])),
  };
}
export type NotesState = Awaited<ReturnType<typeof notesState>>;

/**
 * What's wrong with a plan against the user's notes, op by op (index into plan.ops), and the filler each format takes
 * out. Every id must be one of their notes (outside the Trash) or topics; two levels of subtopics at most, no loops;
 * a format keeps every word. `stale`: formats whose note changed since the pull (the database skips those).
 */
export function planProblems(plan: Plan, s: NotesState) {
  const problems: { i: number; why: string }[] = [];
  const fillers: string[] = [];
  const stale: string[] = [];
  const refs = new Set(plan.ops.flatMap((o) => (o.op === "topic" ? [o.ref] : [])));
  let i = -1;
  const bad = (why: string) => problems.push({ i, why });
  const needNote = (id: string) => {
    const n = s.notes.get(id);
    if (!n) bad(`no note ${id}`);
    else if (n.trashed_at) bad(`note ${id} is in the Trash`);
  };
  const needTopic = (id: string) => { if (!refs.has(id) && !s.topics.has(id)) bad(`no topic ${id}`); };
  const name = (id: string) => {
    const n = s.notes.get(id);
    return n ? shownTitle(n, s.metaTitle.get(id)) : id;
  };
  // Two levels of subtopics at most (his ask, 31 Oct: "category, subcategory, subcategory, then notes"), and no loops,
  // as stored or as this plan leaves it. ponytail: a topic moved under another brings its subtopics along unchecked.
  const parentOf = new Map([...s.topics].map(([id, t]) => [id, t.parent]));
  for (const o of plan.ops) if (o.op === "topic" && o.parent !== undefined) parentOf.set(o.id ?? o.ref, o.parent);
  for (const o of plan.ops) {
    i++;
    if (o.op === "topic") {
      if (o.id) needTopic(o.id);
      o.sources?.forEach(needNote);
      if (o.parent) {
        needTopic(o.parent);
        const seen = new Set([o.id ?? o.ref]);
        let at = o.parent, above = 0;                                    // how many topics sit above the parent
        while (at && !seen.has(at)) { seen.add(at); at = parentOf.get(at) ?? ""; if (at) above++; }
        const named = plan.ops.find((p): p is Extract<typeof p, { op: "topic" }> => p.op === "topic" && p.ref === o.parent);
        const parent = s.topics.get(o.parent)?.name ?? named?.name ?? o.parent;
        if (at) bad(`"${o.name}" can't go under "${parent}": that makes a loop`);
        else if (above >= 2) bad(`"${o.name}" can't go under "${parent}": two levels of subtopics at most`);
      }
    }
    if (o.op === "title" || o.op === "file" || o.op === "unfile" || o.op === "archive") needNote(o.note_id);
    if (o.op === "file" || o.op === "archive_topic") needTopic(o.topic);
    if (o.op === "link") { needNote(o.a); needNote(o.b); }
    if (o.op === "merge") {
      needNote(o.into);
      needNote(o.from);
      if (s.undoneMerges.has(pairKey(o.into, o.from))) bad(`"${name(o.from)}" and "${name(o.into)}": that merge was undone, so they stay two notes (link them instead)`);
    }
    if (o.op === "seen") o.note_ids.forEach(needNote);
    if (o.op === "format") {
      needNote(o.note_id);
      const n = s.notes.get(o.note_id);
      if (n && Date.parse(n.updated_at) !== Date.parse(o.updated_at)) stale.push(name(o.note_id));
      else if (n) {
        const why = formatProblem(n.body, o.body);
        if (why) bad(`format of "${name(o.note_id)}": ${why}`);
        else fillers.push(`  "${name(o.note_id)}": ${fillerDropped(n.body, o.body)} filler words out`);
      }
    }
  }
  return { problems, fillers, stale, name };
}

const contentWords = (s: string) => new Set((s.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []));

/**
 * How much two notes say the same thing: the share of the shorter note's words (4+ letters) that the other has too.
 * Calibrated on his notes (2026-11-14): a typed-then-dictated duplicate Claude merged scored 0.42; the median pair of
 * notes Claude linked as related scored 0.33 (a third of them 0.4 or more: one quoting the other).
 * The in-app librarian only merges at or above MERGE_OVERLAP. ponytail: a word-set heuristic, no meaning; Gemini picks
 * the pairs and this only refuses the ones that aren't near-copies.
 */
export function overlap(a: string, b: string): number {
  const x = contentWords(a), y = contentWords(b);
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  if (small.size < 5) return 0;                                          // too short to tell
  let shared = 0;
  for (const w of small) if (big.has(w)) shared++;
  return shared / small.size;
}
export const MERGE_OVERLAP = 0.4;

/** The plan without the ops that have problems, re-checked until none are left (a dropped topic takes its files). */
export function keepGoodOps(plan: Plan, s: NotesState): { plan: Plan; dropped: string[] } {
  const dropped: string[] = [];
  let ops = plan.ops;
  for (let round = 0; round < 5; round++) {
    const parsed = Plan.safeParse({ ...plan, ops });
    const zodBad = new Set(parsed.success ? [] : parsed.error.issues.map((x) => Number(x.path[1])).filter((n) => Number.isInteger(n)));
    const checked = parsed.success ? planProblems(parsed.data, s).problems : [];
    const badAt = new Set([...zodBad, ...checked.map((p) => p.i)]);
    if (!badAt.size) return { plan: { ...plan, ops }, dropped };
    for (const p of checked) dropped.push(p.why);
    for (const n of zodBad) dropped.push(`op ${ops[n]?.op}: doesn't match the plan format`);
    ops = ops.filter((_, k) => !badAt.has(k));
  }
  return { plan: { ...plan, ops: [] }, dropped };
}
