// Keeps extraction from creating duplicates. Models paraphrase task titles and invent projects that
// already exist under another name ("Sakshi app" for "Sakshi"), so ops are checked after extraction:
//   1. linkNewPicks: plan_today picks for new tasks take the exact create_item title
//   2. snapToExistingProjects: word match of a "new" project against existing names and aliases
//   3. matchNewProjects: Gemini judges the rest by meaning (with the usual fallback chain)
//   4. matchSameWork: in the order's project, work named again in other words is its old task (process-entry.ts calls it)
// A matched project op keeps the heard name in new_project_name; apply_extraction learns it as an alias.
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { generateJsonWithFallback } from "@/lib/ai/json";
import type { Usage } from "@/lib/ai/gemini";
import { isPiece, isPublishing, isRecording, sameThing, stepOf } from "@/lib/order";
import { loadJson, personalPrompt } from "@/lib/prompts";
import { daysBetween, localDay } from "@/lib/time";
import type { ExtractionContext } from "./context";
import { NEEDS_ITEM, type Op } from "./schema";

export type Dropped = { op: Op; reason: string };

const STOP = new Set(["a", "an", "the", "at", "least", "on", "for", "to", "of", "and", "my", "with", "about"]);
const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]+/g)?.filter((w) => !STOP.has(w)) ?? []);
const overlap = (a: Set<string>, b: Set<string>) => {
  const shared = [...a].filter((w) => b.has(w)).length;
  return shared / Math.max(1, Math.min(a.size, b.size));
};

/** A plan_today pick for a task created in the same debrief must carry that task's exact title. */
export function linkNewPicks(ops: Op[]): Op[] {
  const created = ops.filter((o) => o.op === "create_item").map((o) => ({ title: o.title, w: words(o.title) }));
  return ops.map((o) => {
    if (o.op !== "plan_today" || o.item_id || !o.title) return o;
    const w = words(o.title);
    const best = created.map((c) => ({ title: c.title, s: overlap(w, c.w) })).sort((a, b) => b.s - a.s)[0];
    return best && best.s >= 0.6 ? { ...o, title: best.title } : o;
  });
}

/** Drop create_project ops for names mapped to existing projects; point their ops at those projects. */
function retarget(ops: Op[], target: Map<string, { id: string; name: string }>, why: string) {
  const dropped: Dropped[] = [];
  const kept: Op[] = [];
  for (const o of ops) {
    const hit = target.get(o.new_project_name.toLowerCase());
    if (!hit) kept.push(o);
    else if (o.op === "create_project") dropped.push({ op: o, reason: `${why} "${hit.name}"` });
    else kept.push(o.project_id ? o : { ...o, project_id: hit.id });   // new_project_name stays: the heard alias
  }
  return { ops: kept, dropped };
}

const newProjectNames = (ops: Op[]) =>
  [...new Set(ops.filter((o) => o.op === "create_project" && o.new_project_name).map((o) => o.new_project_name))];

type Project = ExtractionContext["projects"][number];

/** Instant, free: the existing project whose name or alias covers every word of the shorter name. */
export function wordMatch(heard: string, projects: Project[]): Project | undefined {
  const w = words(heard);
  const best = projects
    .map((p) => ({ p, s: Math.max(...[p.name, ...p.aliases].map((n) => overlap(w, words(n)))) }))
    .sort((a, b) => b.s - a.s)[0];
  return best && best.s >= 0.99 ? best.p : undefined;
}

export function snapToExistingProjects(ops: Op[], ctx: ExtractionContext): { ops: Op[]; dropped: Dropped[] } {
  const target = new Map<string, { id: string; name: string }>();
  for (const heard of newProjectNames(ops)) {
    const hit = wordMatch(heard, ctx.projects);
    if (hit) target.set(heard.toLowerCase(), { id: hit.id, name: hit.name });
  }
  return retarget(ops, target, "matches existing project");
}

/** By meaning: one Gemini call (match-project.v1, usual fallback chain). Heard name, lowercased → project. Throws. */
export async function meaningMatch(heard: string[], projects: Project[]) {
  const prompt = await personalPrompt("match-project.v2");
  const known = new Map(projects.map((p) => [p.id, p.name]));
  const { value, usage } = await generateJsonWithFallback(
    {
      system: prompt.body,
      user: JSON.stringify({ heard, projects }),
      schema: loadJson<object>("match-project.v1.schema.json"),
    },
    (text) => {
      const parsed = JSON.parse(text) as { matches?: { heard?: string; project_id?: string }[] };
      if (!Array.isArray(parsed.matches)) throw new Error("no matches array");
      return parsed.matches;
    },
  );
  const matches = new Map<string, { id: string; name: string }>();
  for (const m of value) {
    const name = m.project_id ? known.get(m.project_id) : undefined;      // ignore invented ids
    if (name && m.heard && heard.some((h) => h.toLowerCase() === m.heard!.toLowerCase())) {
      matches.set(m.heard.toLowerCase(), { id: m.project_id!, name });
    }
  }
  return { matches, usage };
}

/**
 * The "new" projects that survived the word check, judged by meaning. Only runs when the debrief
 * proposes a new project. Never fails extraction: on any error the ops pass through unchanged.
 */
export async function matchNewProjects(
  ops: Op[],
  ctx: ExtractionContext,
): Promise<{ ops: Op[]; dropped: Dropped[]; usage?: Usage; error?: string }> {
  const heard = newProjectNames(ops);
  if (!heard.length || !ctx.projects.length) return { ops, dropped: [] };
  try {
    const { matches, usage } = await meaningMatch(heard, ctx.projects);
    return { ...retarget(ops, matches, "same project as"), usage };
  } catch (e) {
    return { ops, dropped: [], error: e instanceof Error ? e.message : String(e) };
  }
}

// This model alone: on real debriefs it joined at most 1 of 35 new tasks of one project wrongly per run; Haiku, the last resort, 16 of 110.
const SAME_WORK_MODEL = "gemini-3.8-flash";
const SAME_WORK_MS = 15_000;                                  // the slowest of ~100 answers took 11 s; the cards wait no longer
const LET_GO_DAYS = 45;
const SameWork = z.object({ cards: z.array(z.object({ card: z.number(), task_ids: z.array(z.string()) })) });

/** Do two titles say the same? Case, spaces and a final full stop aside. */
const sameWords = (a: string, b: string) => {
  const plain = (title: string) => title.toLowerCase().replace(/\s/g, "").replace(/\.$/, "");
  return plain(a) === plain(b);
};
/** Under new words a recording stays a recording and a publishing a publishing: the title is the order's step (lib/order.ts). */
const sameStep = (was: string, now: string) => (isRecording(now) || !isRecording(was)) && (isPublishing(now) || !isPublishing(was));

/**
 * One piece of work, one task: only with an order, only in its project. A new recording or publishing (nothing else there
 * is theirs, and reading tasks were joined to the wrong one) that is an old task in other words
 * (open, or let go in the last 45 days) brings the old one back: the new words become its title (`rename`), its first
 * day, moves and details stay. A receipt closes every task it finishes. They stay cards, so the person confirms them.
 * A wrong join hides work, a missing one costs a tap: each old task is joined once, never when another card already
 * changes it, never as another step of the video, and a new promise or goal stays its own (on an old task's card it would
 * be neither).
 * Returns what each changed card becomes ([] = it changes nothing and goes), so it can run beside the notes. Never
 * fails the debrief: without a usable answer in time nothing is joined.
 */
export async function matchSameWork(
  db: SupabaseClient,
  userId: string,
  ctx: ExtractionContext & { order?: { project_id: string } | null },
  ops: Op[],
  transcript: string,
): Promise<{ becomes: Map<Op, Op[]>; dropped: Dropped[]; usage?: Usage; error?: string }> {
  const becomes = new Map<Op, Op[]>(), dropped: Dropped[] = [];
  const project = ctx.order?.project_id;
  if (!project) return { becomes, dropped };
  const called = (o: Op) => o.title.toLowerCase();             // how apply_extraction links a pick to a new task
  const created = new Set(ops.filter((o) => o.op === "create_item").map(called));
  const cards = ops.filter((o) =>
    (o.op === "log_done" || (isPiece(o.title) && ((o.op === "create_item" && o.kind !== "commitment" && o.kind !== "goal") || (o.op === "plan_today" && !o.item_id && !created.has(called(o))))))
    && (o.project_id || wordMatch(o.new_project_name, ctx.projects)?.id) === project);
  if (!cards.length) return { becomes, dropped };

  try {
    const { data, error } = await db.from("items").select("id, title, kind, status, due_date, started_at, last_touched_at")
      .eq("user_id", userId).eq("project_id", project).is("parent_id", null).in("status", ["open", "dropped"])
      .order("last_touched_at", { ascending: false }).limit(150);
    if (error) throw new Error(error.message);
    const today = localDay(ctx.now), dayOf = (iso: string) => localDay(new Date(iso));
    const tasks = data
      .filter((t) => t.kind !== "goal")                        // never a step; and the order itself they tick, no card does
      .filter((t) => t.status === "open" || daysBetween(dayOf(t.last_touched_at), today) <= LET_GO_DAYS)
      .sort((a, b) => a.started_at.localeCompare(b.started_at));
    if (!tasks.length) return { becomes, dropped };

    const prompt = await personalPrompt("same-work.v1");
    const user = [
      `TODAY: ${today}`,
      `TASKS: ${JSON.stringify(tasks.map((t) => ({
        id: t.id, title: t.title, planned: t.due_date ?? "", since: dayOf(t.started_at),
        state: t.status === "open" ? "open" : `let go ${dayOf(t.last_touched_at)}`,
      })))}`,
      `CARDS: ${JSON.stringify(cards.map((o, i) => ({
        card: i + 1, type: o.op === "log_done" ? "done" : "new", title: o.title || o.text,
        planned: (o.op === "plan_today" ? o.occurred_on : o.due_date) || undefined,
      })))}`,
      `WHAT WAS SAID (for context):\n"""\n${transcript.trim()}\n"""`,
    ].join("\n");
    const { value, usage } = await Promise.race([
      generateJsonWithFallback(
        { system: prompt.body, user, schema: loadJson<object>("same-work.v1.schema.json") },
        (text) => SameWork.parse(JSON.parse(text)).cards,
        { primary: SAME_WORK_MODEL, provider: "first" },
      ),
      new Promise<never>((_, no) => setTimeout(() => no(new Error("no answer in time")), SAME_WORK_MS).unref()),
    ]);

    const taken = new Set(ops.filter((o) => NEEDS_ITEM.has(o.op)).map((o) => o.item_id));
    const take = (o: Op, most: number) => {
      const same = o.op === "log_done" ? [] : tasks.filter((t) => t.status === "open" && sameWords(t.title, o.title)).map((t) => t.id);
      const ids = new Set([...same, ...(value.find((c) => c.card === cards.indexOf(o) + 1)?.task_ids ?? [])]);
      const hits = [...ids].flatMap((id) => tasks.find((t) => t.id === id && !taken.has(id) && (o.op === "log_done" || sameStep(t.title, o.title))) ?? []).slice(0, most);
      for (const t of hits) taken.add(t.id);
      return hits;
    };
    const cardOn = (t: { id: string; title: string }, o: Op, kind: Op["op"]): Op => ({
      ...o, op: kind, item_id: t.id, project_id: project,
      ...(kind === "complete_item" ? { title: t.title } : !sameWords(o.title, t.title) && { rename: o.title }),
    });
    const renamed: [Op, string][] = [];
    // Receipts first: what they finished isn't what is still to do.
    for (const o of cards.filter((c) => c.op === "log_done")) {
      const done = take(o, tasks.length);
      if (done.length) becomes.set(o, done.map((t) => cardOn(t, o, "complete_item")));
    }
    for (const o of cards.filter((c) => c.op !== "log_done")) {
      const [t] = take(o, 1);
      if (!t) continue;
      if (isRecording(t.title) && !sameWords(o.title, t.title)) renamed.push([o, t.title]);
      dropped.push({ op: { ...o, item_id: t.id }, reason: `already a task: "${t.title}"` });   // once renamed, its old title is only here
      for (const p of ops) {                                   // the pick for it, or the card itself when it is a pick
        if (p.op === "plan_today" && !p.item_id && called(p) === called(o)) becomes.set(p, [cardOn(t, p, "plan_today")]);
      }
      if (o.op === "plan_today") continue;
      const stays = t.status === "open" && (!o.due_date || o.due_date === t.due_date);     // open already, on the day it has
      const card = cardOn(t, stays ? { ...o, due_date: "" } : o, "reschedule_item");
      becomes.set(o, stays && !card.rename ? [] : [card]);
    }
    // A recording's publishing goes by the new name too, or it would no longer wait for it: "Publish video 2" before the calendar video is recorded.
    for (const [o, was] of renamed) {
      const out = tasks.find((p) => p.status === "open" && !taken.has(p.id) && isPublishing(p.title) && sameThing(p.title, was));
      if (!out) continue;
      taken.add(out.id);
      const title = `Publish ${stepOf({ id: "", title: o.title, notes: null }).name}`;
      becomes.set(o, [...(becomes.get(o) ?? []), cardOn(out, { ...o, title, text: "", due_date: "", occurred_on: "", evidence: "" }, "reschedule_item")]);
    }
    return { becomes, dropped, usage };
  } catch (e) {
    return { becomes: new Map(), dropped: [], error: e instanceof Error ? e.message : String(e) };
  }
}
