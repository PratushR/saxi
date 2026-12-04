// Keeps extraction from creating duplicates. Models paraphrase task titles and invent projects that
// already exist under another name ("Sakshi app" for "Sakshi"), so ops are checked after extraction:
//   1. linkNewPicks: plan_today picks for new tasks take the exact create_item title
//   2. snapToExistingProjects: word match of a "new" project against existing names and aliases
//   3. matchNewProjects: Gemini judges the rest by meaning (with the usual fallback chain)
// A matched project op keeps the heard name in new_project_name; apply_extraction learns it as an alias.
import { generateJsonWithFallback } from "@/lib/ai/json";
import type { Usage } from "@/lib/ai/gemini";
import { loadJson, personalPrompt } from "@/lib/prompts";
import type { ExtractionContext } from "./context";
import type { Op } from "./schema";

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
