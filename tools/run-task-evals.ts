// Task evals: every fixture in evals/tasks through parseTasks (the "Add a task or talk" route's Gemini call), with
// the projects and NOW in evals/tasks/_context.json (a fixture may set its own `now`). Checks per fixture: the
// number of tasks, then per task: `title` and `notes` match (case-insensitive regex), `title_not` doesn't, and due_date,
// due_time and project equal what's given (null = must be empty; a missing key isn't checked).
// Run: npm run evals:tasks   ·   -- --provider auto (with the fallback chain)   ·   -- --only 02
// Exits 1 below 90% of checks. Results land in .tmp/evals/ for diffing between runs.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseTasks, type NewTask } from "@/lib/tasks-ai";

type Expect = { title: string; title_not?: string; notes?: string; due_date?: string | null; due_time?: string | null; project?: string | null };
type Fixture = { name: string; text: string; now?: string; expect: Expect[] };

const arg = (flag: string) => {
  const i = process.argv.indexOf(flag);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const provider = (arg("--provider") ?? "first") as "first" | "auto";
const only = arg("--only");

function checks(fx: Fixture): [string, (got: NewTask[]) => boolean][] {
  const list: [string, (got: NewTask[]) => boolean][] = [[`${fx.expect.length} task(s)`, (got) => got.length === fx.expect.length]];
  fx.expect.forEach((e, i) => {
    const at = (got: NewTask[]) => got[i] ?? { title: "", project_id: null, due_date: null, due_time: null };
    list.push([`#${i + 1} title /${e.title}/`, (got) => new RegExp(e.title, "i").test(at(got).title)]);
    if (e.title_not) list.push([`#${i + 1} title lacks /${e.title_not}/`, (got) => !new RegExp(e.title_not!, "i").test(at(got).title)]);
    if (e.notes) list.push([`#${i + 1} notes /${e.notes}/`, (got) => new RegExp(e.notes!, "i").test(at(got).notes ?? "")]);
    if (e.due_date !== undefined) list.push([`#${i + 1} day ${e.due_date}`, (got) => at(got).due_date === e.due_date]);
    if (e.due_time !== undefined) list.push([`#${i + 1} time ${e.due_time}`, (got) => at(got).due_time === e.due_time]);
    if (e.project !== undefined) list.push([`#${i + 1} project ${e.project}`, (got) => at(got).project_id === e.project]);
  });
  return list;
}

async function main() {
  const dir = "evals/tasks";
  const ctx = JSON.parse(readFileSync(`${dir}/_context.json`, "utf8"));
  const files = readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith("_") && (!only || f.startsWith(only)));

  let passed = 0;
  let total = 0;
  const results = [];
  for (const file of files.sort()) {
    const fx = JSON.parse(readFileSync(`${dir}/${file}`, "utf8")) as Fixture;
    const list = checks(fx);
    total += list.length;
    try {
      const t0 = Date.now();
      const r = await parseTasks(fx.text, ctx.projects, new Date(fx.now ?? ctx.now), { provider });
      const failed = list.filter(([, ok]) => !ok(r.tasks)).map(([label]) => label);
      passed += list.length - failed.length;
      console.log(`\n${failed.length ? "MISS" : "PASS"} ${file}  ${list.length - failed.length}/${list.length}  ${Date.now() - t0}ms`);
      for (const t of r.tasks) console.log(`   task      ${JSON.stringify(t)}`);
      for (const f of failed) console.log(`   failed    ${f}`);
      results.push({ file, failed, tasks: r.tasks, models: r.models });
    } catch (e) {
      console.log(`\nERROR ${file}: ${e instanceof Error ? e.message : e}`);
      results.push({ file, error: String(e) });
    }
  }

  const rate = total ? passed / total : 0;
  console.log(`\n${passed}/${total} = ${(rate * 100).toFixed(0)}% (${provider}) — target 90%`);
  mkdirSync(".tmp/evals", { recursive: true });
  const out = `.tmp/evals/${new Date().toISOString().replace(/[:.]/g, "-")}-tasks-${provider}.json`;
  writeFileSync(out, JSON.stringify({ provider, rate, results }, null, 2));
  console.log(`details: ${out}`);
  process.exitCode = rate >= 0.9 ? 0 : 1;
}

main();
