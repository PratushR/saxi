// Answer evals: every question in evals/answers through the real answer code, over the shared data in
// evals/answers/_data.json. A fixture's checks: each `must` pattern found, no `must_not` pattern (nor Sakshi's
// banned words) found, `empty` answers really empty, and the only_questions flag right. Patterns are
// case-insensitive regular expressions.
// Run: npm run evals:answers   ·   npm run evals:answers -- --provider auto (with the fallback chain)   ·   -- --only 03
// Exits 1 below 90% of checks. Results land in .tmp/evals/ for diffing between runs.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { answer } from "@/lib/answer/answer";
import type { AnswerData } from "@/lib/answer/context";

type Fixture = { name: string; transcript: string; must?: string[]; must_not?: string[]; empty?: boolean; only_questions: boolean };
const BANNED = "\\b(overdue|missed|failed|streak)\\b";

const arg = (flag: string) => {
  const i = process.argv.indexOf(flag);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const provider = (arg("--provider") ?? "first") as "first" | "auto";
const only = arg("--only");

async function main() {
  const dir = "evals/answers";
  const shared = JSON.parse(readFileSync(`${dir}/_data.json`, "utf8"));
  const data: AnswerData = { ...shared, now: new Date(shared.now) };
  const files = readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith("_") && (!only || f.startsWith(only)));

  let passed = 0;
  let total = 0;
  const results = [];
  for (const file of files.sort()) {
    const fx = JSON.parse(readFileSync(`${dir}/${file}`, "utf8")) as Fixture;
    const checks: [string, (a: string, q: boolean) => boolean][] = [
      ...(fx.must ?? []).map((p): [string, (a: string) => boolean] => [`has /${p}/`, (a) => new RegExp(p, "i").test(a)]),
      ...[...(fx.must_not ?? []), BANNED].map((p): [string, (a: string) => boolean] => [`lacks /${p}/`, (a) => !new RegExp(p, "i").test(a)]),
      ...(fx.empty ? [["is empty", (a: string) => a === ""] as [string, (a: string) => boolean]] : []),
      [`only_questions ${fx.only_questions}`, (_a, q) => q === fx.only_questions],
    ];
    total += checks.length;
    try {
      const r = await answer(data, fx.transcript, { provider });
      const failed = checks.filter(([, ok]) => !ok(r.reply.answer, r.reply.only_questions)).map(([label]) => label);
      passed += checks.length - failed.length;
      console.log(`\n${failed.length ? "MISS" : "PASS"} ${file}  ${checks.length - failed.length}/${checks.length}  ${r.usage.provider}/${r.usage.model} ${r.usage.ms}ms`);
      console.log(`   answer    ${JSON.stringify(r.reply.answer)}  (only_questions: ${r.reply.only_questions})`);
      for (const f of failed) console.log(`   failed    ${f}`);
      results.push({ file, failed, reply: r.reply, usage: r.usage });
    } catch (e) {
      console.log(`\nERROR ${file}: ${e instanceof Error ? e.message : e}`);
      results.push({ file, error: String(e) });
    }
  }

  const rate = total ? passed / total : 0;
  console.log(`\n${passed}/${total} = ${(rate * 100).toFixed(0)}% (${provider}) — target 90%`);
  mkdirSync(".tmp/evals", { recursive: true });
  const out = `.tmp/evals/${new Date().toISOString().replace(/[:.]/g, "-")}-answers-${provider}.json`;
  writeFileSync(out, JSON.stringify({ provider, rate, results }, null, 2));
  console.log(`details: ${out}`);
  process.exitCode = rate >= 0.9 ? 0 : 1;
}

main();
