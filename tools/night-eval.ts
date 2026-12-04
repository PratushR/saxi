// The night-run quality gate (W2, DEPLOY_PLAN §3.8): the in-app steps on the owner's real data, dry (nothing written),
// against where his Claude routine (and he) filed things. Each check hides the answer and asks the model again.
// Run: npx tsx --env-file=.env tools/night-eval.ts [--model gemini-3.8-flash] [--notes 30] [--days 3]
// Writes .tmp/night-eval/report.md (the side-by-side) and prints the scores.
import { mkdirSync, writeFileSync } from "node:fs";
import { formatProblem } from "@/lib/notes/librarian";
import { pullBrief } from "@/lib/night/brief";
import { pullFiling } from "@/lib/night/filing";
import { thinkBrief, thinkFiling, thinkFormat, thinkTidy, thinkTimeline, nightModel } from "@/lib/night/steps";
import { pullTimeline } from "@/lib/night/timeline";
import { notesState, pullNotes } from "@/lib/night/tidy";
import { asUser } from "@/lib/request-user";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";
import { briefSection, FILING } from "@/lib/brief";

const arg = (flag: string) => {
  const i = process.argv.indexOf(flag);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const only = arg("--only")?.split(",");
const want = (part: string) => !only || only.includes(part);
const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : "–");

async function main() {
  const db = createAdminClient();
  const owner = await getOwnerId(db);
  const model = arg("--model");
  const o = model ? { model } : {};
  const sample = Number(arg("--notes")) || 30;
  const days = Number(arg("--days")) || 3;
  const out: string[] = [`# Night-run eval · ${new Date().toISOString().slice(0, 16)} · ${model ?? nightModel()}`, ""];
  const scores: Record<string, string> = {};

  await asUser(owner, async () => {
    const { pull, full } = await pullNotes(db, owner);
    const state = await notesState(db, owner);
    // 1. Notes: the latest notes Claude filed, shown as new and unfiled. Same topic = agree; its parent or subtopic = near.
    if (want("notes")) {
    const { data: metas, error } = await db.from("note_meta").select("note_id, topic_id, topic_by, filed_at").eq("user_id", owner)
      .eq("topic_by", "librarian").not("topic_id", "is", null).order("filed_at", { ascending: false }).limit(sample * 2);
    if (error) throw error;
    const live = new Set(pull.index.filter((n) => !n.archived).map((n) => n.id));
    const picked = (metas ?? []).filter((m) => live.has(m.note_id)).slice(0, sample);
    const truth = new Map(picked.map((m) => [m.note_id as string, m.topic_id as string]));
    const evalPull = {
      ...pull,
      changed: full([...truth.keys()]).map((n) => ({ ...n, meta: n.meta && { ...n.meta, topic_id: null, topic: null, related: [] } })),
      index: pull.index.filter((n) => !truth.has(n.id)),
    };
    const tidy = await thinkTidy(evalPull, state, o);
    const parent = new Map(pull.topics.map((t) => [t.id as string, (t.parent_id as string | null) ?? ""]));
    const name = new Map(pull.topics.map((t) => [t.id as string, t.name as string]));
    const made = new Map(tidy.plan.ops.flatMap((x) => (x.op === "topic" ? [[x.ref, x.name] as const] : [])));
    const existing = new Map(tidy.plan.ops.flatMap((x) => (x.op === "topic" && x.id ? [[x.ref, x.id] as const] : [])));
    let same = 0, near = 0, unfiled = 0;
    const rows: string[] = [];
    for (const [id, want] of truth) {
      const f = tidy.plan.ops.find((x) => x.op === "file" && x.note_id === id) as { topic: string } | undefined;
      const got = f?.topic && (existing.get(f.topic) ?? f.topic);   // a ref on a topic op with an id files into that topic
      if (!got) unfiled++;
      else if (got === want) same++;
      else if (parent.get(got) === want || parent.get(want) === got) near++;
      const title = full([id])[0]?.title || state.metaTitle.get(id)?.title || id;
      rows.push(`| ${title.slice(0, 50)} | ${name.get(want)} | ${got ? name.get(got) ?? `new: ${made.get(got) ?? got}` : "(left unfiled)"} |`);
    }
    scores["notes filed like Claude"] = `${pct(same, truth.size)} (${pct(same + near, truth.size)} counting its parent or subtopic; ${unfiled} unfiled; ${truth.size} notes)`;
    const merges = tidy.plan.ops.filter((x) => x.op === "merge");
    out.push("## 1. Notes: where they're filed", "", `Claude's topic vs ${model ?? nightModel()}'s, ${truth.size} notes Claude filed most recently.`, "",
      "| Note | Claude | Night run |", "|---|---|---|", ...rows, "",
      `Merges proposed: ${merges.length}${merges.map((m) => (m.op === "merge" ? `\n- ${state.metaTitle.get(m.from)?.title || m.from} → ${state.metaTitle.get(m.into)?.title || m.into}` : "")).join("")}`,
      `Dropped by the checks: ${tidy.dropped.length ? tidy.dropped.join("; ") : "none"}`, "");
    }
    // 2. Filing: the last days' tasks and sessions with their project hidden (rows he filed himself left out).
    if (want("filing")) {
    const fp = await pullFiling(db, owner, { days });
    const hide = new Map<string, string>();
    const blank = <T extends { id: string; project: string; his_pick?: boolean }>(r: T) => {
      if (!r.project || r.his_pick) return r;
      hide.set(r.id, r.project);
      return { ...r, project: "" };
    };
    const sessions = fp.sessions.map(blank);
    const tasks = fp.tasks.map((t) => ("changed" in t && t.changed ? blank(t) : t));
    const filing = await thinkFiling({ ...fp, sessions, tasks }, o);
    const moved = new Map([...filing.plan.tasks, ...filing.plan.sessions].filter((r) => r.project).map((r) => [r.id, r.project!]));
    let agree = 0;
    const frows: string[] = [];
    for (const [id, want] of hide) {
      const got = moved.get(id);
      if (got?.toLowerCase() === want.toLowerCase()) agree++;
      const r = fp.sessions.find((s) => s.id === id) ?? fp.tasks.find((t) => t.id === id);
      frows.push(`| ${(r && "minutes" in r ? `${r.title} (${r.minutes}m)` : r?.title ?? id).slice(0, 60)} | ${want} | ${got ?? "(none)"} |`);
    }
    scores["tasks and sessions filed like Claude"] = `${pct(agree, hide.size)} (${hide.size} rows, last ${days} days)`;
    out.push("## 2. Tasks and sessions: which project", "", "| Row | Claude / him | Night run |", "|---|---|---|", ...frows, "",
      `Project changes proposed: ${filing.plan.projects.map((p) => `${p.from ? `${p.from} → ` : ""}${p.name}`).join(", ") || "none"}`, "");
    }
    // 3. Formatting: walls of text without headings under 1,500 words (what the night run picks); any changed word is refused.
    if (want("format")) {
    const walls = pull.unformatted.filter((w) => w.words <= 1500 && !/^#{1,6}s/m.test(state.notes.get(w.id)!.body)).slice(0, 3);
    let passed = 0;
    out.push("## 3. Formatting", "");
    for (const w of walls) {
      const body = state.notes.get(w.id)!.body;
      const r = await thinkFormat(body, o).catch((e) => ({ body: null, why: String(e) }));
      const why = r.body ? formatProblem(body, r.body) : r.why;
      if (!why) passed++;
      out.push(`- ${w.title} (${w.words} words): ${why ? `refused, ${why}` : "kept every word"}`);
    }
    scores["formats that keep every word"] = `${passed}/${walls.length}`;
    out.push("");
    }
    // 4. The brief: sections and the filing rules, next to Claude's.
    if (want("brief")) {
    const bp = await pullBrief(db, owner);
    const brief = await thinkBrief(bp, o);
    const sections = ["Who they are", "Projects", "Current priorities", "Patterns", "The last 7 days", "How to file their time", "People"];
    const have = sections.filter((s) => new RegExp(`^## ${s}`, "mi").test(brief.brief));
    scores["brief sections"] = `${have.length}/${sections.length}, ${brief.brief.split(/\s+/).length} words, ${brief.brief.length} characters (store limit 14,000)`;
    out.push("## 4. The brief's filing rules", "", "**Claude:**", "", briefSection(bp.current_brief.text, FILING), "", "**Night run:**", "", briefSection(brief.brief, FILING), "");
    }
    // 5. The Timeline: the periods that need words now, next to what Claude wrote.
    if (want("timeline")) {
    const tp = await pullTimeline(db, owner);
    const tl = await thinkTimeline(tp, o);
    const claude = (scope: string, period: string) => ({ day: tp.day, week: tp.week, month: tp.month, year: tp.year } as Record<string, { period: string; have: { title: string; line: string } | null }[]>)[scope]
      .find((x) => x.period === period)?.have;
    scores["timeline digests valid"] = `${tl.digests.length}/${tl.wanted}`;
    out.push("## 5. The Timeline", "", ...tl.digests.map((d) => {
      const c = claude(d.scope, d.period);
      return `- **${d.scope} ${d.period}**\n  - Claude: ${c ? `${c.title} — ${c.line}` : "(none yet)"}\n  - Night run: ${d.title} — ${d.line}`;
    }), "");
    }
  });

  out.splice(2, 0, "## Scores", "", ...Object.entries(scores).map(([k, v]) => `- **${k}:** ${v}`), "");
  mkdirSync(".tmp/night-eval", { recursive: true });
  const file = `.tmp/night-eval/report${model ? `-${model}` : ""}.md`;
  writeFileSync(file, out.join("\n"));
  for (const [k, v] of Object.entries(scores)) console.log(`${k}: ${v}`);
  console.log(`Side by side: ${file}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
