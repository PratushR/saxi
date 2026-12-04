// The filing tidy (his note of 31 Oct; workflows/note-lib.md, Night run C), for any user: everything a project decides
// (pull), and the plan written to projects, tasks, sessions and ledger lines (apply, undo). What the user filed
// themselves is refused; a task's steps and ledger lines move with it; every run is kept in filing_runs for undo.
// Shared by tools/filing-*.ts and the in-app night run.
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { briefSection, FILING } from "@/lib/brief";
import { addDays, dayStart, localDay } from "@/lib/time";

/** Every row of a query, past PostgREST's 1,000-row page. */
async function all<T>(q: () => { range: (a: number, b: number) => PromiseLike<{ data: T[] | null; error: unknown }> }) {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await q().range(from, from + 999);
    if (error) throw error;
    out.push(...(data ?? []));
    if ((data ?? []).length < 1000) return out;
  }
}

const minutes = (s: { started_at: string; ended_at: string | null }) =>
  s.ended_at ? Math.round((Date.parse(s.ended_at) - Date.parse(s.started_at)) / 60_000) : 0;
const short = (t: string | null | undefined, n: number) => (t ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** The window's tasks, sessions and ledger lines with the projects, the brief's rules and what they filed themselves. */
export async function pullFiling(db: SupabaseClient, userId: string, opts: { days?: number; all?: boolean } = {}) {
  const everything = Boolean(opts.all);
  const days = Math.max(1, opts.days || 1);
  const today = localDay();
  const from = everything ? "2000-01-01T00:00:00Z" : dayStart(addDays(today, -days)).toISOString();
  const month = dayStart(addDays(today, -30)).toISOString();

  type P = { id: string; name: string; aliases: string[] | null; description: string | null; kind: string | null; status: string };
  type I = { id: string; title: string; notes: string | null; status: string; source: string; project_id: string | null; parent_id: string | null; project_by_him: boolean; updated_at: string; completed_at: string | null; due_date: string | null };
  type S = { id: string; started_at: string; ended_at: string | null; title: string | null; summary: string | null; description: string | null; project_id: string | null; project_suggestion: string | null; item_id: string | null; auto: boolean; project_by_him: boolean };
  type E = { id: string; occurred_on: string; type: string; text: string; item_id: string | null; project_id: string | null; created_at: string };

  const [settings, projects, items, sessions, events] = await Promise.all([
    db.from("settings").select("brief").eq("user_id", userId).maybeSingle(),
    db.from("projects").select("id, name, aliases, description, kind, status").eq("user_id", userId).order("name"),
    all<I>(() => db.from("items").select("id, title, notes, status, source, project_id, parent_id, project_by_him, updated_at, completed_at, due_date").eq("user_id", userId)),
    all<S>(() => db.from("time_sessions").select("id, started_at, ended_at, title, summary, description, project_id, project_suggestion, item_id, auto, project_by_him").eq("user_id", userId).not("ended_at", "is", null)),
    all<E>(() => db.from("events").select("id, occurred_on, type, text, item_id, project_id, created_at").eq("user_id", userId)),
  ]);
  if (settings.error) throw settings.error;
  if (projects.error) throw projects.error;
  const name = new Map((projects.data as P[]).map((p) => [p.id, p.name]));
  const project = (id: string | null) => (id ? name.get(id) ?? "" : "");

  const recent = (iso: string) => iso >= from;
  return {
    window: everything ? "everything" : [addDays(today, -days), addDays(today, -1)],
    rules: briefSection(settings.data?.brief, FILING),
    // What they filed themselves: never moved by the tidy, and the best evidence of where work goes.
    his_choices: [
      ...items.filter((i) => i.project_by_him).map((i) => `task "${i.title}" → ${project(i.project_id) || "No project"}`),
      ...sessions.filter((s) => s.project_by_him).map((s) => `session "${s.title}" → ${project(s.project_id) || "No project"}`),
    ],
    projects: (projects.data as P[]).map((p) => {
      const its = sessions.filter((s) => s.project_id === p.id);
      return {
        name: p.name, status: p.status, kind: p.kind, aliases: p.aliases ?? [], description: p.description ?? "",
        open_tasks: items.filter((i) => i.project_id === p.id && i.status === "open").length,
        hours_30d: +(its.filter((s) => s.started_at >= month).reduce((a, s) => a + minutes(s), 0) / 60).toFixed(1),
        sessions_30d: its.filter((s) => s.started_at >= month).length,
      };
    }),
    // New projects the filers proposed for work no project fitted, with how often.
    // One pass into a Map (a copy of the tally per session was quadratic), the 200 most frequent: the names are the person's to write.
    suggestions: [...sessions.filter((s) => !s.project_id && s.project_suggestion)
      .reduce((a, s) => a.set(s.project_suggestion!.slice(0, 120), (a.get(s.project_suggestion!.slice(0, 120)) ?? 0) + 1), new Map<string, number>())]
      .sort((x, y) => y[1] - x[1]).slice(0, 200).map(([suggested, times]) => ({ suggested, times })),
    // Open tasks always (they're their lists); closed ones only when they changed in the window.
    tasks: items.filter((i) => i.status === "open" || recent(i.updated_at)).map((i) => ({
      id: i.id, title: i.title, ...(i.notes && { notes: short(i.notes, 200) }), status: i.status, source: i.source,
      project: project(i.project_id), ...(i.parent_id && { subtask_of: i.parent_id }), ...(i.project_by_him && { his_pick: true }),
      ...(recent(i.updated_at) && { changed: true }),
    })),
    sessions: sessions.filter((s) => recent(s.started_at) && minutes(s) > 0).map((s) => ({
      id: s.id, day: localDay(new Date(s.started_at)), minutes: minutes(s), by: s.auto ? "pc" : "him",
      title: s.title ?? "", summary: short(s.summary, 220), ...(!s.auto && s.description && { his_words: short(s.description, 300) }),
      project: project(s.project_id), ...(s.project_suggestion && !s.project_id && { suggested: s.project_suggestion }),
      ...(s.item_id && { task: s.item_id }), ...(s.project_by_him && { his_pick: true }),
    })),
    // Ledger lines on no task (receipts, decisions, wins, ideas): a task's lines follow the task when it moves.
    // "log_done" lines are an old extraction's receipts without words (hidden everywhere): nothing to file them by.
    ledger: events.filter((e) => !e.item_id && e.type !== "note" && !e.text.startsWith("log_") && recent(e.created_at)).map((e) => ({
      id: e.id, day: e.occurred_on, type: e.type, text: short(e.text, 160), project: project(e.project_id),
    })),
  };
}
export type FilingPull = Awaited<ReturnType<typeof pullFiling>>;

const Name = z.string().trim().min(2).max(60);
const Why = z.string().max(240).optional();
const Move = { id: z.uuid(), project: z.string().trim().max(60).optional(), why: Why };   // project: a name, "" = none

export const FilingPlan = z.strictObject({
  projects: z.array(z.strictObject({
    name: Name,
    from: Name.optional(),                                    // rename: the project's name now
    description: z.string().trim().min(10).max(600).optional(),
    aliases: z.array(z.string().trim().min(1).max(60)).max(20).optional(),   // the whole list
    kind: z.enum(["client", "internal", "personal"]).optional(),
    why: Why,
  })).max(30).default([]),
  tasks: z.array(z.strictObject({ ...Move, title: z.string().trim().min(3).max(200).optional() })
    .refine((c) => c.project !== undefined || c.title !== undefined, "a task change sets a project or a title")).max(500).default([]),
  sessions: z.array(z.strictObject({ ...Move, title: z.string().trim().min(3).max(120).optional() })
    .refine((c) => c.project !== undefined || c.title !== undefined, "a session change sets a project or a title")).max(1000).default([]),
  ledger: z.array(z.strictObject({ ...Move, project: z.string().trim().max(60) })).max(500).default([]),
});
export type FilingPlan = z.infer<typeof FilingPlan>;
export type FilingProblem = { part: "projects" | "tasks" | "sessions" | "ledger"; i: number; why: string };

type Project = { id: string; name: string; aliases: string[]; description: string | null; kind: string; status: string };
type Undo = {
  projects: Record<string, Omit<Project, "id"> | null>;                     // null = made by this run
  items: Record<string, { project_id: string | null; title: string }>;
  sessions: Record<string, { project_id: string | null; title: string | null; project_suggestion: string | null }>;
  events: Record<string, { project_id: string | null }>;
};

const lower = (s: string) => s.toLowerCase();
const chunks = <T,>(xs: T[], n = 200) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

async function rows<T>(db: SupabaseClient, table: string, columns: string, ids: string[], userId: string, key = "id"): Promise<T[]> {
  const out: T[] = [];
  for (const part of chunks([...new Set(ids)])) {
    const { data, error } = await db.from(table).select(columns).eq("user_id", userId).in(key, part);
    if (error) throw error;
    out.push(...((data ?? []) as T[]));
  }
  return out;
}

/**
 * Checks the plan against the user's rows; with `write` and no problems, writes it (one filing_runs row first, so
 * undo always works). Returns a line per change, the problems (nothing is written when there are any) and the run id.
 */
export async function applyFiling(db: SupabaseClient, userId: string, plan: FilingPlan, write: boolean) {
  const { data: projectRows, error } = await db.from("projects").select("id, name, aliases, description, kind, status").eq("user_id", userId);
  if (error) throw error;
  const projects = (projectRows ?? []) as Project[];
  const problems: FilingProblem[] = [];
  const say: string[] = [];

  // 1. Projects. After this, `final` maps each name a later change may use to its project (or to "new:<name>").
  const final = new Map(projects.filter((p) => p.status === "active").map((p) => [lower(p.name), p.id]));
  const nameOf = new Map(projects.map((p) => [p.id, p.name]));
  const projectOps = plan.projects.map((op, i) => {
    const bad = (why: string) => problems.push({ part: "projects", i, why });
    const current = projects.find((p) => lower(p.name) === lower(op.from ?? op.name));
    if (op.from && !current) bad(`no project "${op.from}" to rename`);
    const clash = projects.find((p) => lower(p.name) === lower(op.name) && p.id !== current?.id);
    if (op.from && clash) bad(`"${op.name}" is already a project: merge them instead (tools/merge-projects.ts)`);
    if (current) {
      if (op.from) final.delete(lower(op.from));
      final.set(lower(op.name), current.id);
      nameOf.set(current.id, op.name);
      say.push(`project ${op.from ? `"${op.from}" → "${op.name}"` : `"${op.name}"`}${current.status !== "active" ? " (reopened)" : ""}` +
        `${op.description ? " · described" : ""}${op.aliases ? ` · aliases ${op.aliases.join(", ")}` : ""}${op.why ? ` (${op.why})` : ""}`);
    } else {
      final.set(lower(op.name), `new:${op.name}`);
      say.push(`project "${op.name}" (new)${op.description ? " · described" : " · NO DESCRIPTION"}${op.why ? ` (${op.why})` : ""}`);
      if (!op.description) bad(`new project "${op.name}" needs a description`);
    }
    return { op, current };
  });
  const target = (name: string | undefined, bad: (why: string) => void) => {
    if (name === undefined) return undefined;
    if (name === "") return null;
    const id = final.get(lower(name));
    if (!id) bad(`no active project "${name}"`);
    return id ?? null;
  };
  const label = (id: string | null | undefined) => (id ? (id.startsWith("new:") ? id.slice(4) : nameOf.get(id) ?? "?") : "No project");

  // 2. What moves, checked against what they filed themselves.
  type Item = { id: string; title: string; source: string; project_id: string | null; project_by_him: boolean; parent_id: string | null };
  type Session = { id: string; title: string | null; project_id: string | null; project_suggestion: string | null; project_by_him: boolean };
  type Event = { id: string; text: string; item_id: string | null; project_id: string | null };
  const items = await rows<Item>(db, "items", "id, title, source, project_id, project_by_him, parent_id", plan.tasks.map((t) => t.id), userId);
  const sessions = await rows<Session>(db, "time_sessions", "id, title, project_id, project_suggestion, project_by_him", plan.sessions.map((s) => s.id), userId);
  const ledger = await rows<Event>(db, "events", "id, text, item_id, project_id", plan.ledger.map((e) => e.id), userId);

  const taskMoves = plan.tasks.map((c, i) => {
    const bad = (why: string) => problems.push({ part: "tasks", i, why });
    const row = items.find((r) => r.id === c.id);
    const to = target(c.project, bad);
    if (!row) bad(`no task ${c.id}`);
    else {
      if (to !== undefined && row.project_by_him && to !== row.project_id) bad(`task "${row.title}": they put it in ${label(row.project_id)} themselves`);
      if (c.title && row.source === "manual") bad(`task "${row.title}": they typed that title themselves`);
      if (to !== undefined && row.parent_id) bad(`task "${row.title}" is a step: move its task instead`);
      say.push(`task "${row.title}"${c.title ? ` → "${c.title}"` : ""}${to !== undefined ? ` · ${label(row.project_id)} → ${label(to)}` : ""}${c.why ? ` (${c.why})` : ""}`);
    }
    return { c, row, to };
  });
  const sessionMoves = plan.sessions.map((c, i) => {
    const bad = (why: string) => problems.push({ part: "sessions", i, why });
    const row = sessions.find((r) => r.id === c.id);
    const to = target(c.project, bad);
    if (!row) bad(`no session ${c.id}`);
    else {
      if (to !== undefined && row.project_by_him && to !== row.project_id) bad(`session "${row.title}": they filed it in ${label(row.project_id)} themselves`);
      say.push(`session "${row.title}"${c.title ? ` → "${c.title}"` : ""}${to !== undefined ? ` · ${label(row.project_id)} → ${label(to)}` : ""}${c.why ? ` (${c.why})` : ""}`);
    }
    return { c, row, to };
  });
  const ledgerMoves = plan.ledger.map((c, i) => {
    const bad = (why: string) => problems.push({ part: "ledger", i, why });
    const row = ledger.find((r) => r.id === c.id);
    const to = target(c.project, bad);
    if (!row) bad(`no ledger line ${c.id}`);
    else {
      if (row.item_id) bad(`ledger line "${row.text}" is a task's: move the task`);
      say.push(`ledger "${row.text.slice(0, 70)}" · ${label(row.project_id)} → ${label(to)}${c.why ? ` (${c.why})` : ""}`);
    }
    return { c, row, to };
  });

  const counts = { projects: plan.projects.length, tasks: plan.tasks.length, sessions: plan.sessions.length, ledger: plan.ledger.length };
  if (problems.length || !write) return { say, problems, counts, runId: null };

  // 3. Before-images first: the run row exists before anything changes, so undo can always put it back.
  const moved = taskMoves.filter((m) => m.to !== undefined && m.to !== m.row!.project_id).map((m) => m.row!.id);
  const steps = moved.length ? await rows<Item>(db, "items", "id, title, source, project_id, project_by_him, parent_id", moved, userId, "parent_id") : [];
  const lines = moved.length ? await rows<Event>(db, "events", "id, text, item_id, project_id", [...moved, ...steps.map((s) => s.id)], userId, "item_id") : [];
  const undo: Undo = { projects: {}, items: {}, sessions: {}, events: {} };
  for (const { current } of projectOps) if (current) undo.projects[current.id] = { name: current.name, aliases: current.aliases, description: current.description, kind: current.kind, status: current.status };
  for (const r of [...items, ...steps]) undo.items[r.id] = { project_id: r.project_id, title: r.title };
  for (const r of sessions) undo.sessions[r.id] = { project_id: r.project_id, title: r.title, project_suggestion: r.project_suggestion };
  for (const r of [...ledger, ...lines]) undo.events[r.id] = { project_id: r.project_id };
  const run = await db.from("filing_runs").insert({ user_id: userId, plan, undo }).select("id").single();
  if (run.error) throw run.error;

  const created = new Map<string, string>();
  for (const { op, current } of projectOps) {
    const fields = {
      name: op.name, status: "active",
      ...(op.description && { description: op.description }),
      ...(op.kind && { kind: op.kind }),
      ...(op.aliases ? { aliases: op.aliases } : op.from && current ? { aliases: [...new Set([...current.aliases, current.name])] } : {}),
    };
    if (current) {
      const { error: e } = await db.from("projects").update(fields).eq("id", current.id).eq("user_id", userId);
      if (e) throw e;
    } else {
      const { data, error: e } = await db.from("projects").insert({ user_id: userId, ...fields }).select("id").single();
      if (e) throw e;
      created.set(lower(op.name), data.id);
      undo.projects[data.id] = null;
    }
  }
  if (created.size) {                                          // the undo learns the ids this run made
    const { error: e } = await db.from("filing_runs").update({ undo }).eq("id", run.data.id);
    if (e) throw e;
  }
  const id = (to: string | null | undefined) => (to?.startsWith("new:") ? created.get(lower(to.slice(4)))! : to);

  for (const { c, row, to } of taskMoves) {
    const patch = { ...(c.title && { title: c.title }), ...(to !== undefined && { project_id: id(to) }) };
    const { error: e } = await db.from("items").update(patch).eq("id", row!.id).eq("user_id", userId);
    if (e) throw e;
    if (to !== undefined && to !== row!.project_id) {          // its steps and its ledger lines go with it
      const kids = steps.filter((s) => s.parent_id === row!.id).map((s) => s.id);
      if (kids.length) {
        const { error: k } = await db.from("items").update({ project_id: id(to) }).in("id", kids).eq("user_id", userId);
        if (k) throw k;
      }
      const { error: l } = await db.from("events").update({ project_id: id(to) }).in("item_id", [row!.id, ...kids]).eq("user_id", userId);
      if (l) throw l;
    }
  }
  for (const { c, row, to } of sessionMoves) {
    const patch = { ...(c.title && { title: c.title }), ...(to !== undefined && { project_id: id(to), project_suggestion: null }) };
    const { error: e } = await db.from("time_sessions").update(patch).eq("id", row!.id).eq("user_id", userId);
    if (e) throw e;
  }
  for (const { row, to } of ledgerMoves) {
    const { error: e } = await db.from("events").update({ project_id: id(to) }).eq("id", row!.id).eq("user_id", userId);
    if (e) throw e;
  }
  return { say, problems, counts, runId: run.data.id as string };
}

/** The plan without the rows that have problems (a dropped project takes the moves into it on the next check). */
export function withoutProblems(plan: FilingPlan, problems: FilingProblem[]): FilingPlan {
  const drop = (part: FilingProblem["part"]) => new Set(problems.filter((p) => p.part === part).map((p) => p.i));
  const keep = <T,>(xs: T[], part: FilingProblem["part"]) => xs.filter((_, i) => !drop(part).has(i));
  return { projects: keep(plan.projects, "projects"), tasks: keep(plan.tasks, "tasks"), sessions: keep(plan.sessions, "sessions"), ledger: keep(plan.ledger, "ledger") };
}

/** Puts the newest filing tidy back. Returns what it did, or null when there was none. */
export async function undoFiling(db: SupabaseClient, userId: string) {
  const { data: run, error } = await db.from("filing_runs").select("id, ran_at, undo").eq("user_id", userId).is("undone_at", null)
    .order("ran_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw error;
  if (!run) return null;
  const undo = run.undo as Undo;
  // Projects back first, so the rows below can point at them again; a project this run made goes last.
  for (const [pid, was] of Object.entries(undo.projects)) if (was) {
    const { error: e } = await db.from("projects").update(was).eq("id", pid).eq("user_id", userId);
    if (e) throw e;
  }
  for (const [iid, was] of Object.entries(undo.items)) {
    const { error: e } = await db.from("items").update(was).eq("id", iid).eq("user_id", userId);
    if (e) throw e;
  }
  for (const [sid, was] of Object.entries(undo.sessions)) {
    const { error: e } = await db.from("time_sessions").update(was).eq("id", sid).eq("user_id", userId);
    if (e) throw e;
  }
  for (const [eid, was] of Object.entries(undo.events)) {
    const { error: e } = await db.from("events").update(was).eq("id", eid).eq("user_id", userId);
    if (e) throw e;
  }
  const kept: string[] = [];
  for (const [pid, was] of Object.entries(undo.projects)) if (was === null) {
    const [i, s, e] = await Promise.all(["items", "time_sessions", "events"].map((t) =>
      db.from(t).select("id", { count: "exact", head: true }).eq("project_id", pid)));
    if ((i.count ?? 0) + (s.count ?? 0) + (e.count ?? 0) > 0) { kept.push(pid); continue; }   // something new went in since
    const { error: d } = await db.from("projects").delete().eq("id", pid).eq("user_id", userId);
    if (d) throw d;
  }
  const { error: u } = await db.from("filing_runs").update({ undone_at: new Date().toISOString() }).eq("id", run.id);
  if (u) throw u;
  return { ranAt: run.ran_at as string, kept: kept.length };
}
