// A blind, fair comparison of night-run models (his ask, 14 Nov: Gemini Argon vs Claude Sonnet 5.5 vs Opus): the same
// frozen input for everyone, the same checks and the same scoring, against where his Claude routine and he filed
// things. Two tasks, the ones that need judgment: filing notes into topics (with merges) and filing tasks and sessions
// into projects.
// Run: npx tsx --env-file=.env tools/night-compare.ts freeze                       saves the inputs (+ the key, apart)
//      npx tsx --env-file=.env tools/night-compare.ts run <label> [--model m] [--thinking low|medium|high]   a Gemini contestant
//      npx tsx --env-file=.env tools/night-compare.ts score                        scores every plan in plans/
// A Claude session plays by reading .tmp/night-compare/packet/*.md and writing plans/<label>-notes.json and
// plans/<label>-filing.json (see packet/README.md).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { pullFiling, type FilingPull } from "@/lib/night/filing";
import { filingMessage, thinkFiling, thinkTidy, tidyMessage } from "@/lib/night/steps";
import { notesState, pullNotes, type NotesPull, type NotesState } from "@/lib/night/tidy";
import { loadJson, personalPrompt } from "@/lib/prompts";
import { asUser } from "@/lib/request-user";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";

const DIR = ".tmp/night-compare";
const arg = (flag: string) => {
  const i = process.argv.indexOf(flag);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : "–");

type Frozen = {
  at: string;
  notesPull: NotesPull;
  state: { notes: [string, unknown][]; metaTitle: [string, unknown][]; topics: [string, unknown][]; undoneMerges: string[] };
  filingPull: FilingPull;
};
type Key = { notes: Record<string, string>; filing: Record<string, string>; parent: Record<string, string>; topicName: Record<string, string> };

const thaw = (s: Frozen["state"]): NotesState => ({
  notes: new Map(s.notes), metaTitle: new Map(s.metaTitle), topics: new Map(s.topics), undoneMerges: new Set(s.undoneMerges),
} as NotesState);

async function freeze(db: ReturnType<typeof createAdminClient>, owner: string) {
  const sample = Number(arg("--notes")) || 30;
  const days = Number(arg("--days")) || 3;
  const { pull, full } = await pullNotes(db, owner);
  const state = await notesState(db, owner);
  // Notes: the latest notes his routine filed, shown as new and unfiled.
  const { data: metas, error } = await db.from("note_meta").select("note_id, topic_id").eq("user_id", owner)
    .eq("topic_by", "librarian").not("topic_id", "is", null).order("filed_at", { ascending: false }).limit(sample * 2);
  if (error) throw error;
  const live = new Set(pull.index.filter((n) => !n.archived).map((n) => n.id));
  const picked = (metas ?? []).filter((m) => live.has(m.note_id)).slice(0, sample);
  const notesKey = Object.fromEntries(picked.map((m) => [m.note_id as string, m.topic_id as string]));
  const notesPull = {
    ...pull,
    changed: full(Object.keys(notesKey)).map((n) => ({ ...n, meta: n.meta && { ...n.meta, topic_id: null, topic: null, related: [] } })),
    index: pull.index.filter((n) => !(n.id in notesKey)),
  };
  // Filing: the last days' tasks and sessions with their project hidden (rows he filed himself left out).
  const fp = await pullFiling(db, owner, { days });
  const filingKey: Record<string, string> = {};
  const blank = <T extends { id: string; project: string; his_pick?: boolean }>(r: T) => {
    if (!r.project || r.his_pick) return r;
    filingKey[r.id] = r.project;
    return { ...r, project: "" };
  };
  const filingPull = { ...fp, sessions: fp.sessions.map(blank), tasks: fp.tasks.map((t) => (t.changed ? blank(t) : t)) };

  const frozen: Frozen = {
    at: new Date().toISOString(), notesPull, filingPull,
    state: { notes: [...state.notes], metaTitle: [...state.metaTitle], topics: [...state.topics], undoneMerges: [...state.undoneMerges] },
  };
  const key: Key = {
    notes: notesKey, filing: filingKey,
    parent: Object.fromEntries(pull.topics.map((t) => [t.id, (t.parent_id as string | null) ?? ""])),
    topicName: Object.fromEntries(pull.topics.map((t) => [t.id, t.name as string])),
  };
  for (const d of ["", "/packet", "/plans", "/key"]) mkdirSync(DIR + d, { recursive: true });
  writeFileSync(`${DIR}/frozen.json`, JSON.stringify(frozen));
  writeFileSync(`${DIR}/key/key.json`, JSON.stringify(key));

  // The packet a Claude session reads: the same system prompt and input the in-app night sends.
  const packet = async (name: string, schema: string, input: string, out: string) => {
    const prompt = await personalPrompt(name);
    writeFileSync(`${DIR}/packet/${out}.md`, [
      `# Task: ${out} (prompt ${prompt.id})`, "",
      "## Instructions (the system prompt the night run uses)", "", prompt.body, "",
      "## Output", "", `One JSON object matching this schema, nothing else. Write it to \`${DIR}/plans/<your label>-${out}.json\`.`, "",
      "```json", JSON.stringify(loadJson(schema), null, 1), "```", "",
      "## Input", "", input,
    ].join("\n"));
  };
  await packet("night-tidy.v2", "night-tidy.v2.schema.json", tidyMessage(notesPull), "notes");
  await packet("night-filing.v1", "night-filing.v1.schema.json", filingMessage(filingPull), "filing");
  writeFileSync(`${DIR}/packet/README.md`, [
    "# Blind test: you are one contestant", "",
    "Read only `notes.md` and `filing.md` in this folder. Each has instructions, an output schema and the input.",
    "Write your two answers as JSON files in `../plans/`, named `<label>-notes.json` and `<label>-filing.json`",
    "(label: your model, e.g. `sonnet-5.5`).", "",
    "Rules: don't open any other file under `.tmp/night-compare/` (the key is there), don't query the database or run",
    "the repo's tools, don't look at git history. Judge from the input alone, as the night run would.",
  ].join("\n"));
  console.log(`Frozen ${Object.keys(notesKey).length} notes and ${Object.keys(filingKey).length} tasks and sessions → ${DIR}/packet/`);
}

async function run(label: string) {
  const f = JSON.parse(readFileSync(`${DIR}/frozen.json`, "utf8")) as Frozen;
  const o = { model: arg("--model"), thinking: arg("--thinking") as "low" | "medium" | "high" | undefined };
  const started = Date.now();
  const [tidy, filing] = await Promise.all([thinkTidy(f.notesPull, thaw(f.state), o), thinkFiling(f.filingPull, o)]);
  writeFileSync(`${DIR}/plans/${label}-notes.json`, JSON.stringify(tidy.raw, null, 1));
  writeFileSync(`${DIR}/plans/${label}-filing.json`, JSON.stringify(filing.raw, null, 1));
  writeFileSync(`${DIR}/plans/${label}-meta.json`, JSON.stringify({ tidy: tidy.meta, filing: filing.meta, ms: Date.now() - started }));
  console.log(`${label}: plans written (${Math.round((Date.now() - started) / 1000)} s)`);
}

async function score() {
  const f = JSON.parse(readFileSync(`${DIR}/frozen.json`, "utf8")) as Frozen;
  const key = JSON.parse(readFileSync(`${DIR}/key/key.json`, "utf8")) as Key;
  const labels = [...new Set(readdirSync(`${DIR}/plans`).filter((x) => x.endsWith("-notes.json")).map((x) => x.replace(/-notes\.json$/, "")))];
  const state = thaw(f.state);
  const rows: string[] = [];
  const detail: string[] = [`# Night-run models, blind · input frozen ${f.at}`, ""];
  for (const label of labels.sort()) {
    const read = (part: string) => JSON.parse(readFileSync(`${DIR}/plans/${label}-${part}.json`, "utf8"));
    const tidy = await thinkTidy(f.notesPull, state, { answer: read("notes"), answerBy: label });
    const filing = existsSync(`${DIR}/plans/${label}-filing.json`) ? await thinkFiling(f.filingPull, { answer: read("filing"), answerBy: label }) : null;
    let same = 0, near = 0, unfiled = 0;
    const made = new Map(tidy.plan.ops.flatMap((x) => (x.op === "topic" ? [[x.ref, x.name] as const] : [])));
    const existing = new Map(tidy.plan.ops.flatMap((x) => (x.op === "topic" && x.id ? [[x.ref, x.id] as const] : [])));
    const wrong: string[] = [];
    for (const [id, want] of Object.entries(key.notes)) {
      const to = (tidy.plan.ops.find((x) => x.op === "file" && x.note_id === id) as { topic: string } | undefined)?.topic;
      const got = to && (existing.get(to) ?? to);                  // a ref on a topic op with an id files into that topic
      if (!got) unfiled++;
      else if (got === want) same++;
      else if (key.parent[got] === want || key.parent[want] === got) near++;
      if (got !== want) wrong.push(`| ${(state.metaTitle.get(id) as { title?: string } | undefined)?.title || id} | ${key.topicName[want]} | ${got ? key.topicName[got] ?? `new: ${made.get(got) ?? got}` : "(unfiled)"} |`);
    }
    const merges = tidy.plan.ops.filter((x) => x.op === "merge").length;
    const moved = new Map(filing ? [...filing.plan.tasks, ...filing.plan.sessions].filter((r) => r.project).map((r) => [r.id, r.project!]) : []);
    const fileKey = Object.entries(key.filing);
    const agree = fileKey.filter(([id, want]) => moved.get(id)?.toLowerCase() === want.toLowerCase()).length;
    const meta = existsSync(`${DIR}/plans/${label}-meta.json`) ? JSON.parse(readFileSync(`${DIR}/plans/${label}-meta.json`, "utf8")) : null;
    const n = Object.keys(key.notes).length;
    rows.push(`| ${label} | ${pct(same, n)} | ${pct(same + near, n)} | ${unfiled} | ${merges} | ${tidy.dropped.length} | ${filing ? pct(agree, fileKey.length) : "–"} | ${meta ? `${Math.round(meta.ms / 1000)} s` : "–"} |`);
    detail.push(`## ${label}`, "", "| Note | His routine | This model |", "|---|---|---|", ...wrong, "",
      `Dropped by the checks: ${tidy.dropped.join("; ") || "none"}`, "");
  }
  const table = [
    `Notes: ${Object.keys(key.notes).length} his routine filed most recently, shown as new · Tasks and sessions: ${Object.keys(key.filing).length}, project hidden`, "",
    "| Model | Notes: same topic | + parent or subtopic | Left unfiled | Merges | Dropped ops | Tasks and sessions | Time |",
    "|---|---|---|---|---|---|---|---|", ...rows,
  ];
  writeFileSync(`${DIR}/report.md`, [...detail.slice(0, 2), ...table, "", ...detail.slice(2)].join("\n"));
  console.log(table.join("\n"));
  console.log(`\nDetails: ${DIR}/report.md`);
}

async function main() {
  const [cmd, label] = process.argv.slice(2);
  const db = createAdminClient();
  const owner = await getOwnerId(db);
  await asUser(owner, async () => {
    if (cmd === "freeze") return freeze(db, owner);
    if (cmd === "run" && label) return run(label);
    if (cmd === "score") return score();
    throw new Error("usage: night-compare.ts freeze | run <label> [--model m] [--thinking t] | score");
  });
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
