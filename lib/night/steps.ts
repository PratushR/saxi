// The night steps for every user (W2, DEPLOY_PLAN §3.8): the same reading and the same checks as the owner's Claude
// routine (workflows/note-lib.md), with the plan written by NIGHT_MODEL through lib/ai/json.ts (Gemini today; the
// Claude API once he switches). Each `think*` turns pulled data into a checked plan (the evals call these on their own);
// each step pulls, thinks and, with `write`, applies. Model output is data: every id is checked against the user's own
// rows, bad items are dropped one by one, and a step with nothing to read makes no AI call.
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { generateJsonWithFallback } from "@/lib/ai/json";
import { formatProblem, Plan, PlanOp } from "@/lib/notes/librarian";
import { isChecklist } from "@/lib/notes/model";
import { loadJson, personalPrompt } from "@/lib/prompts";
import { addAsks, applyYes, NewAsk } from "./asks";
import { pullBrief, storeBrief, type BriefPull } from "./brief";
import { applyDebriefNotes, DebriefPlan, pullDebriefs, type DebriefPull } from "./debrief";
import { applyFiling, FilingPlan, pullFiling, withoutProblems, type FilingPull } from "./filing";
import { Digest, pullTimeline, storeDigests, type TimelinePull } from "./timeline";
import { archiveEmptyTopics, keepGoodOps, longestParagraph, MERGE_OVERLAP, notesState, overlap, pullNotes, type NotesPull, type NotesState } from "./tidy";

/** The model every night step asks first; lib/ai/json.ts falls back to EXTRACT_FALLBACK_MODEL. */
export const nightModel = () => process.env.NIGHT_MODEL || process.env.DEBRIEF_MODEL || "gemini-4-argon";

export type Meta = { prompt: string; model: string; ms: number; input_tokens?: number; output_tokens?: number; thought_tokens?: number; fallback_from?: string };
type Thinking = "minimal" | "low" | "medium" | "high";

/**
 * One night call: the versioned prompt, filled for this user, and its schema; `parse` sees the raw JSON. `o.answer`
 * (evals): a plan written elsewhere for the same prompt and input, e.g. by a Claude session in a blind test, checked
 * and scored exactly like the model's.
 */
async function ask<T>(name: string, user: string, parse: (v: unknown) => T, thinking: Thinking | undefined, o: Opts) {
  const prompt = await personalPrompt(name);
  if (o.answer !== undefined) return { value: parse(o.answer), meta: { prompt: prompt.id, model: o.answerBy ?? "given", ms: 0 } as Meta };
  const schema = loadJson<object>(`${name}.schema.json`);
  const model = o.model;
  thinking = o.thinking ?? thinking;
  const { value, usage, fallbackFrom } = await generateJsonWithFallback(
    { system: prompt.body, user, schema, thinking }, (t) => parse(JSON.parse(t)), model ? { model } : { primary: nightModel() });
  const meta: Meta = {
    prompt: prompt.id, model: usage.model, ms: usage.ms, input_tokens: usage.input_tokens, output_tokens: usage.output_tokens,
    thought_tokens: usage.thought_tokens,
    ...(fallbackFrom && { fallback_from: fallbackFrom.slice(0, 300) }),
  };
  return { value, meta };
}

const Loose = (...keys: string[]) => z.object(Object.fromEntries(keys.map((k) => [k, z.array(z.record(z.string(), z.unknown())).default([])])));
/** Optional fields a model filled with "" or [] mean "not given". */
const given = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== "" && v !== null && !(Array.isArray(v) && !v.length)));
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n…(the rest is cut)` : s);
const json = (label: string, v: unknown) => `${label}:\n${JSON.stringify(v)}`;
export type Opts = { model?: string; thinking?: Thinking; answer?: unknown; answerBy?: string };

// ── A. Notes from debriefs ─────────────────────────────────────────────────────────────────────────────────────────

export async function thinkDebrief(pull: DebriefPull, o: Opts = {}) {
  const debriefs = pull.debriefs.map((d) => ({ ...d, transcript: cut(d.transcript ?? "", 30_000), notes: d.notes.map((n) => ({ ...n, body: cut(n.body, 8_000) })) }));
  const { value, meta } = await ask("night-debrief-notes.v1", json("DEBRIEFS", debriefs), Loose("create", "append").parse, "low", o);
  const entries = new Set(pull.debriefs.map((d) => d.entry_id));
  const notes = new Set(pull.debriefs.flatMap((d) => d.notes.map((n) => n.note_id)));
  const item = DebriefPlan.shape;
  const create = value.create.map(given).flatMap((c) => {
    const p = item.create.element.safeParse({ title: c.title, body: c.body, entry_id: c.entry_id });
    return p.success && entries.has(p.data.entry_id) ? [p.data] : [];
  }).slice(0, 10);
  const append = value.append.map(given).flatMap((a) => {
    const p = item.append.element.safeParse({ note_id: a.note_id, text: a.text, entry_id: a.entry_id });
    return p.success && entries.has(p.data.entry_id) && notes.has(p.data.note_id) ? [p.data] : [];
  }).slice(0, 10);
  return { plan: DebriefPlan.parse({ until: pull.until, create, append }), meta, dropped: value.create.length + value.append.length - create.length - append.length };
}

async function stepDebrief(db: SupabaseClient, userId: string, write: boolean) {
  const pull = await pullDebriefs(db, userId);
  if (!pull.debriefs.length) return { nothing: "no new debriefs" };
  const { plan, meta, dropped } = await thinkDebrief(pull);
  if (write) await applyDebriefNotes(db, userId, plan, true);
  return { ...meta, debriefs: pull.debriefs.length, created: plan.create.length, appended: plan.append.length, dropped };
}

// ── The notes tidy (with merges on their own, his note of 9 Nov) ────────────────────────────────────────────────────

const SENT_CHARS = 80_000;      // changed notes sent in full per night; the rest wait for the next night
const NOTE_CHARS = 6_000;
const INDEX_LINES = 400;
const MERGES_A_NIGHT = 5;
const FORMATS_A_NIGHT = 3;
// Longer notes come back with a heading or a word changed too often (evals 2026-11-14: 0/3 over 2,400 words); the
// checker refuses those anyway, so they aren't sent.
const FORMAT_WORDS = 1500;
const words = (t: string) => (t.match(/[\p{L}\p{N}]+/gu) ?? []).length;

/** The changed notes that go in tonight (newest first, within the budget), and the notes worth a format. */
export function tidyInput(pull: NotesPull) {
  let budget = SENT_CHARS;
  const sent: NotesPull["changed"] = [];
  for (const n of pull.changed) {
    const size = Math.min(n.text.length, NOTE_CHARS) + 200;
    if (sent.length && budget - size < 0) break;
    budget -= size;
    sent.push(n);
  }
  const wall = (t: string) => !isChecklist(t) && longestParagraph(t) > 120;
  const toFormat = [
    ...sent.filter((n) => wall(n.text) && words(n.text) <= FORMAT_WORDS).map((n) => ({ id: n.id, body: n.text, updated_at: n.updated_at })),
  ];
  return { sent, toFormat, backlog: pull.unformatted.filter((u) => u.words <= FORMAT_WORDS).slice(0, 2).map((u) => u.id) };
}

/** One note given shape (night-format.v1); null when the checker refuses it (a word changed). */
export async function thinkFormat(body: string, o: Opts = {}) {
  const { value, meta } = await ask("night-format.v1", body, z.object({ body: z.string().min(1) }).parse, "low", o);
  const why = formatProblem(body, value.body);
  return { body: why ? null : value.body, why, meta };
}

/** What the tidy model reads: TOPICS, CHANGED NOTES, INDEX, PROJECTS. */
export function tidyMessage(pull: NotesPull) {
  const { sent } = tidyInput(pull);
  return [
    json("TOPICS", pull.topics.filter((t) => !t.archived).map((t) => ({
      id: t.id, kind: t.kind, name: t.name, parent: t.parent_id, notes: t.notes, summary: t.summary,
      ...(t.archived_sources.length && { archived_sources: t.archived_sources }),
    }))),
    json("CHANGED NOTES", sent.map((n) => ({
      id: n.id, title: n.title, librarian_title: n.meta?.title || undefined, topic: n.meta?.topic_id ?? null, topic_name: n.meta?.topic ?? null,
      topic_by: n.meta?.topic_by === "you" ? "you" : undefined, related: n.meta?.related?.length ? n.meta.related : undefined,
      checklist: n.checklist || undefined, created: n.created_at.slice(0, 10), text: cut(n.text, NOTE_CHARS),
    }))),
    `INDEX (id | title | topic | gist):\n${pull.index.filter((n) => !n.archived).slice(0, INDEX_LINES).map((n) => `${n.id} | ${n.title} | ${n.topic ?? "-"} | ${n.gist}`).join("\n")}`,
    json("PROJECTS", pull.projects),
  ].join("\n\n");
}

export async function thinkTidy(pull: NotesPull, state: NotesState, o: Opts & { formats?: { id: string; body: string; updated_at: string }[] } = {}) {
  const { sent } = tidyInput(pull);
  const user = tidyMessage(pull);
  const { value, meta } = await ask("night-tidy.v2", user, Loose("topics", "titles", "files", "unfiles", "links", "merges", "asks").parse, "medium", o);
  // One list per kind of change (a flat op list got its fields mixed up, 2026-11-14); topics first, as the database runs them.
  const proposed = [
    ...value.topics.map((x) => ({ ...x, op: "topic" })), ...value.titles.map((x) => ({ ...x, op: "title" })),
    ...value.files.map((x) => ({ ...x, op: "file" })), ...value.unfiles.map((x) => ({ ...x, op: "unfile" })),
    ...value.links.map((x) => ({ ...x, op: "link" })), ...value.merges.map((x) => ({ ...x, op: "merge" })),
  ];

  const asks: NewAsk[] = [];
  const ops: PlanOp[] = [];
  const dropped: string[] = [];
  const text = (id: string) => { const n = state.notes.get(id); return n ? `${n.title}\n${n.body}` : ""; };
  let merges = 0;
  for (const raw of proposed) {
    const g = given(raw);
    const was = g.op === "topic" && typeof g.id === "string" ? state.topics.get(g.id) : undefined;
    if (was && typeof g.name === "string" && g.name.trim() !== was.name) {      // a rename is theirs to say yes to
      asks.push({ area: "notes", question: `Rename *${was.name}* to *${g.name.trim()}*?`, why: "the librarian's suggestion", op: { op: "topic", ref: "r", kind: "topic", id: g.id as string, name: g.name.trim() } });
      g.name = was.name;
    }
    const p = PlanOp.safeParse(g);
    if (!p.success) { dropped.push(`${String(g.op)}: doesn't match the format`); continue; }
    if (p.data.op === "merge") {
      const score = overlap(text(p.data.into), text(p.data.from));
      if (score < MERGE_OVERLAP || ++merges > MERGES_A_NIGHT) { dropped.push(`merge refused (overlap ${score.toFixed(2)})`); continue; }
    }
    if (p.data.op === "archive" || p.data.op === "archive_topic") continue;     // not in the schema; asks only
    ops.push(p.data);
  }
  for (const raw of value.asks) {
    const a = given(raw);
    const q = typeof a.question === "string" ? a.question.slice(0, 200) : "";
    const why = typeof a.why === "string" ? a.why.slice(0, 300) : undefined;
    const op = a.kind === "archive_note" && state.notes.has(String(a.note_id)) ? { op: "archive", note_id: a.note_id }
      : a.kind === "archive_topic" && state.topics.has(String(a.topic_id)) ? { op: "archive_topic", topic: a.topic_id }
        : a.kind === "rename_topic" && state.topics.has(String(a.topic_id)) && a.new_name ? { op: "topic", ref: "r", kind: "topic", id: a.topic_id, name: a.new_name }
          : null;
    const parsed = op && NewAsk.safeParse({ area: "notes", question: q, why, op });
    if (parsed?.success) asks.push(parsed.data);
  }
  // Formats ride in the same tidy (one Undo); never on a note a merge touches (its Undo looks for the exact text).
  const merged = new Set(ops.flatMap((x) => (x.op === "merge" ? [x.into, x.from] : [])));
  for (const f of o.formats ?? []) if (!merged.has(f.id)) ops.push({ op: "format", note_id: f.id, body: f.body, updated_at: f.updated_at });
  ops.push({ op: "seen", note_ids: sent.map((n) => n.id) });
  const { plan, dropped: refused } = keepGoodOps({ meta: { workflow: meta.prompt, model: meta.model }, ops } as Plan, state);
  return { plan, asks, meta, dropped: [...dropped, ...refused], sent: sent.length, waiting: pull.changed.length - sent.length, raw: value };
}

async function stepTidy(db: SupabaseClient, userId: string, write: boolean) {
  const { pull } = await pullNotes(db, userId);
  const { sent, toFormat, backlog } = tidyInput(pull);
  if (!sent.length) return { nothing: "no new or changed notes" };
  const state = await notesState(db, userId);
  // A few walls of text a night: tonight's first, then the backlog.
  const candidates = [...toFormat, ...backlog.flatMap((id) => {
    const n = state.notes.get(id);
    return n ? [{ id, body: n.body, updated_at: n.updated_at }] : [];
  })].slice(0, FORMATS_A_NIGHT);
  const formatted = await Promise.allSettled(candidates.map(async (c) => ({ ...c, ...(await thinkFormat(c.body)) })));
  const formats = formatted.flatMap((r) => (r.status === "fulfilled" && r.value.body ? [{ id: r.value.id, body: r.value.body, updated_at: r.value.updated_at }] : []));
  const { plan, asks, meta, dropped, waiting } = await thinkTidy(pull, state, { formats });
  let counts: Record<string, number> = {};
  if (write) {
    const { data, error } = await db.rpc("apply_librarian_plan", { p_user: userId, p_plan: plan });
    if (error) throw error;
    counts = Object.fromEntries(Object.entries(data.counts as Record<string, number>).filter(([, v]) => v));
    await addAsks(db, userId, asks);
    counts.empty_topics_archived = (await archiveEmptyTopics(db, userId)).length;   // a topic the tidy emptied
  }
  return {
    ...meta, notes: sent.length, waiting, ops: plan.ops.length, counts, asks: asks.length,
    formats: `${formats.length}/${candidates.length}`, ...(dropped.length && { dropped: dropped.slice(0, 12) }),
  };
}

// ── B. The brief ──────────────────────────────────────────────────────────────────────────────────────────────────

export async function thinkBrief(pull: BriefPull, o: Opts = {}) {
  const input = { ...pull, open_items: pull.open_items.slice(0, 150), pc_filed_30_days: pull.pc_filed_30_days.slice(0, 150) };
  const { value, meta } = await ask("night-brief.v1", json("DATA", input), z.object({ brief: z.string().min(1) }).parse, "low", o);
  return { brief: value.brief, meta };
}

async function stepBrief(db: SupabaseClient, userId: string, write: boolean) {
  const pull = await pullBrief(db, userId);
  const { brief, meta } = await thinkBrief(pull);
  if (write) await storeBrief(db, userId, brief);
  return { ...meta, words: brief.split(/\s+/).length };
}

// ── C. The filing tidy ────────────────────────────────────────────────────────────────────────────────────────────

/** What the filing model reads. */
export function filingMessage(pull: FilingPull) {
  return [
    json("PROJECTS", pull.projects.filter((p) => p.status === "active")),
    `FILING RULES:\n${pull.rules || "(none yet)"}`,
    json("THEIR CHOICES", pull.his_choices.slice(0, 80)),
    json("SUGGESTED", pull.suggestions),
    json("TASKS", pull.tasks.filter((t) => t.changed || !t.project).slice(0, 150)),
    json("SESSIONS", pull.sessions.slice(0, 150)),
    json("LEDGER", pull.ledger.slice(0, 100)),
  ].join("\n\n");
}

export async function thinkFiling(pull: FilingPull, o: Opts = {}) {
  const input = filingMessage(pull);
  const { value, meta } = await ask("night-filing.v1", input, Loose("projects", "tasks", "sessions", "ledger", "asks").parse, "medium", o);
  const current = new Map<string, string>([...pull.tasks, ...pull.sessions, ...pull.ledger].map((r) => [r.id, r.project]));
  const one = <K extends "projects" | "tasks" | "sessions" | "ledger">(part: K, item: Record<string, unknown>) => {
    const p = FilingPlan.safeParse({ [part]: [item] });
    return p.success ? (p.data[part][0] as FilingPlan[K][number]) : null;
  };
  // A move to "" (no project) or to where it already is means nothing here; titles still count.
  const move = (r: Record<string, unknown>) => {
    const g = given(r);
    if (g.project !== undefined && String(g.project).toLowerCase() === (current.get(String(g.id)) ?? "").toLowerCase()) delete g.project;
    return g;
  };
  const plan: FilingPlan = {
    projects: value.projects.map(given).flatMap((r) => one("projects", r) ?? []),
    tasks: value.tasks.map(move).filter((r) => r.project !== undefined || r.title !== undefined).flatMap((r) => one("tasks", r) ?? []),
    sessions: value.sessions.map(move).filter((r) => r.project !== undefined || r.title !== undefined).flatMap((r) => one("sessions", r) ?? []),
    ledger: value.ledger.map(move).filter((r) => r.project !== undefined).flatMap((r) => one("ledger", r) ?? []),
  };
  const projectId = new Map(pull.projects.map((p) => [p.name.toLowerCase(), p] as const));
  const asks: { kind: string; from?: string; into?: string; project?: string; question: string; why?: string }[] = value.asks.map(given) as never;
  return { plan, asks, projectId, meta, raw: value };
}

async function stepFiling(db: SupabaseClient, userId: string, write: boolean) {
  const pull = await pullFiling(db, userId, { days: 1 });
  if (!pull.sessions.length && !pull.ledger.length && !pull.tasks.some((t) => t.changed || !t.project)) return { nothing: "nothing filed yesterday" };
  const { plan: first, asks, meta } = await thinkFiling(pull);
  let plan = first;
  const dropped: string[] = [];
  for (let round = 0; round < 3; round++) {
    const check = await applyFiling(db, userId, plan, false);
    if (!check.problems.length) break;
    dropped.push(...check.problems.map((p) => p.why));
    plan = withoutProblems(plan, check.problems);
  }
  const rows = plan.projects.length + plan.tasks.length + plan.sessions.length + plan.ledger.length;
  let asked = 0;
  if (write) {
    if (rows) {
      const done = await applyFiling(db, userId, plan, true);
      if (done.problems.length) throw new Error(done.problems.map((p) => p.why).join("; "));
    }
    // Merging or archiving a project: their call, by name → id. Ids come from their own projects only.
    const { data: projects, error } = await db.from("projects").select("id, name").eq("user_id", userId);
    if (error) throw error;
    const id = (name?: string) => projects?.find((p) => p.name.toLowerCase() === (name ?? "").toLowerCase())?.id;
    const valid = asks.flatMap((a) => {
      const op = a.kind === "merge_project" && id(a.from) && id(a.into) && id(a.from) !== id(a.into) ? { op: "merge_project", from: id(a.from), into: id(a.into) }
        : a.kind === "archive_project" && id(a.project) ? { op: "archive_project", project: id(a.project) } : null;
      const p = op && NewAsk.safeParse({ area: "projects", question: String(a.question ?? "").slice(0, 200), why: a.why?.slice(0, 300), op });
      return p?.success ? [p.data] : [];
    });
    asked = await addAsks(db, userId, valid);
  }
  return {
    ...meta, projects: plan.projects.length, tasks: plan.tasks.length, sessions: plan.sessions.length, ledger: plan.ledger.length,
    asks: asked, ...(dropped.length && { dropped: dropped.slice(0, 12) }),
  };
}

// ── D. The Timeline's words ───────────────────────────────────────────────────────────────────────────────────────

const DAYS_A_NIGHT = 10;

/** What a night writes: the days that need words (the newest 10), then the weeks, months and years that need them. */
export function timelineInput(pull: TimelinePull) {
  const days = pull.day.filter((d) => d.need).slice(-DAYS_A_NIGHT).map((d) => ({ ...d, sessions: (d as { sessions?: string[] }).sessions?.slice(0, 60) }));
  const inDay = (from: string, to: string) => pull.day.filter((d) => d.period >= from && d.period < to && d.have).map((d) => ({ day: d.period, ...d.have }));
  const nextWeek = (k: string) => { const d = new Date(`${k}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 7); return d.toISOString().slice(0, 10); };
  const weeks = pull.week.filter((w) => w.need).map((w) => ({ ...w, days: inDay(w.period, nextWeek(w.period)) }));
  const months = pull.month.filter((m) => m.need).map((m) => ({
    ...m, weeks: pull.week.filter((w) => w.period.slice(0, 7) === m.period.slice(0, 7) && w.have).map((w) => ({ week: w.period, ...w.have })),
  }));
  const years = pull.year.filter((y) => y.need).map((y) => ({ ...y, month_words: pull.month.filter((m) => m.period.startsWith(y.period.slice(0, 4)) && m.have).map((m) => ({ month: m.period, ...m.have })) }));
  return { days, weeks, months, years, wanted: new Set([...days.map((d) => `day:${d.period}`), ...weeks.map((w) => `week:${w.period}`), ...months.map((m) => `month:${m.period}`), ...years.map((y) => `year:${y.period}`)]) };
}

export async function thinkTimeline(pull: TimelinePull, o: Opts = {}) {
  const { wanted, ...input } = timelineInput(pull);
  const { value, meta } = await ask("night-timeline.v1", json("TO WRITE", { today: pull.today, ...input }), Loose("digests").parse, "low", o);
  const seen = new Set<string>();
  const digests: Digest[] = [];
  let dropped = 0;
  for (const raw of value.digests) {
    const p = Digest.safeParse(given(raw));
    const key = p.success ? `${p.data.scope}:${p.data.period}` : "";
    if (!p.success || !wanted.has(key) || seen.has(key)) { dropped++; continue; }
    seen.add(key);
    digests.push(p.data);
  }
  return { digests, meta, dropped, wanted: wanted.size };
}

async function stepTimeline(db: SupabaseClient, userId: string, write: boolean) {
  const pull = await pullTimeline(db, userId);
  if (!timelineInput(pull).wanted.size) return { nothing: "every period has its words" };
  const { digests, meta, dropped, wanted } = await thinkTimeline(pull);
  if (write && digests.length) await storeDigests(db, userId, digests, meta.prompt);
  return { ...meta, digests: digests.length, of: wanted, dropped };
}

// ── The run ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Their yes answers, notes from debriefs (the tidy then files them), the tidy, the filing, the brief, the Timeline. The
 * filing goes before the brief (the owner's routine has it after, then fixes the brief): the brief's filing rules are
 * learned from where the work sits, so they must see it filed right (a test user's brief learned "Figma → Personal"
 * from a session the filing then moved, 2026-11-14).
 */
export const STEPS = {
  asks: async (db: SupabaseClient, userId: string, write: boolean) => {
    const lines = await applyYes(db, userId, !write);
    const empty = write ? await archiveEmptyTopics(db, userId) : [];
    return lines.length || empty.length ? { applied: lines.length, empty_topics_archived: empty.length } : { nothing: "no yes answers waiting" };
  },
  debrief: stepDebrief,
  tidy: stepTidy,
  filing: stepFiling,
  brief: stepBrief,
  timeline: stepTimeline,
} satisfies Record<string, (db: SupabaseClient, userId: string, write: boolean) => Promise<object>>;
export type Step = keyof typeof STEPS;
