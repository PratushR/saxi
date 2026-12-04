// Answer evals: every question in evals/answers through the real answer code, over the shared data in
// evals/answers/_data.json. A fixture's checks: each `must` pattern found, no `must_not` pattern (nor Sakshi's
// banned words) found, `empty` answers really empty, and the only_questions flag right. Patterns are
// case-insensitive regular expressions. A fixture's `now` asks its question at another moment of the same data: the
// same question has another right answer on another day (a free tomorrow, a full today).
// Run: npm run evals:answers   ·   npm run evals:answers -- --provider auto (with the fallback chain)   ·   -- --only 03
//      -- --runs 10            every question 10 times: a small model's answers vary, so judge a change by many runs
//      -- --client Acme        the made-up client "Northwind" under another name, in the data and the checks: an answer
//                              must not lean on what a project happens to be called (found 2026-12-04)
//      -- --extra 4            the first 4 tasks of evals/answers/_extra.json added to the data (up to 8): open tasks
//                              due on days no question asks about, or with no date, so every right answer stays the
//                              same. An answer must not lean on what else is in the data either: two tasks due
//                              eleven days out turned "what's due on Friday?" into "nothing" (found 2026-12-04)
//      -- --model <id>         that model only (the owner's account answers on OWNER_MODEL)
// Exits 1 below 90% of checks. Results land in .tmp/evals/ for diffing between runs.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { answer } from "@/lib/answer/answer";
import type { AnswerData } from "@/lib/answer/context";

type Fixture = { name: string; transcript: string; now?: string; must?: string[]; must_not?: string[]; empty?: boolean; only_questions: boolean };
type Answered = Awaited<ReturnType<typeof answer>>;
type Try = { failed: string[]; reply: Answered["reply"]; usage: Answered["usage"] } | { error: string };
const BANNED = "\\b(overdue|missed|failed|streak)\\b";

const arg = (flag: string) => {
  const i = process.argv.indexOf(flag);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const provider = (arg("--provider") ?? "first") as "first" | "auto";
const only = arg("--only");
const model = arg("--model");
const client = arg("--client");
const thinking = arg("--thinking") as "minimal" | "low" | "medium" | "high" | undefined;
const runs = Math.max(1, Number(arg("--runs") ?? 1));
const extra = Math.max(0, Number(arg("--extra") ?? 0));
const load = (path: string) => JSON.parse(client ? readFileSync(path, "utf8").replaceAll("Northwind", client) : readFileSync(path, "utf8"));

async function main() {
  const dir = "evals/answers";
  const shared = load(`${dir}/_data.json`);
  const data: AnswerData = { ...shared, tasks: [...shared.tasks, ...load(`${dir}/_extra.json`).slice(0, extra)], now: new Date(shared.now) };
  // --only 01,04: those questions.
  const files = readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith("_") && (!only || only.split(",").some((o) => f.startsWith(o))));

  let passed = 0;
  let total = 0;
  const results = [];
  for (const file of files.sort()) {
    const fx = load(`${dir}/${file}`) as Fixture;
    const checks: [string, (a: string, q: boolean) => boolean][] = [
      ...(fx.must ?? []).map((p): [string, (a: string) => boolean] => [`has /${p}/`, (a) => new RegExp(p, "i").test(a)]),
      ...[...(fx.must_not ?? []), BANNED].map((p): [string, (a: string) => boolean] => [`lacks /${p}/`, (a) => !new RegExp(p, "i").test(a)]),
      ...(fx.empty ? [["is empty", (a: string) => a === ""] as [string, (a: string) => boolean]] : []),
      [`only_questions ${fx.only_questions}`, (_a, q) => q === fx.only_questions],
    ];
    // The repeats of one question go out together; the questions stay in order.
    const tries = await Promise.all(Array.from({ length: runs }, async (): Promise<Try> => {
      try {
        const r = await answer(fx.now ? { ...data, now: new Date(fx.now) } : data, fx.transcript, { provider, model, thinking });
        return { failed: checks.filter(([, ok]) => !ok(r.reply.answer, r.reply.only_questions)).map(([label]) => label), reply: r.reply, usage: r.usage };
      } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) };
      }
    }));
    total += checks.length * runs;
    const clean = tries.filter((t) => "failed" in t && !t.failed.length).length;
    for (const t of tries) if ("failed" in t) passed += checks.length - t.failed.length;
    const first = tries.find((t) => "failed" in t && (runs === 1 || t.failed.length)) ?? tries[0];   // with repeats: show a miss, if any
    if (runs > 1) console.log(`\n${clean === runs ? "PASS" : "MISS"} ${file}  ${clean}/${runs} runs clean`);
    if ("error" in first) console.log(`\nERROR ${file}: ${first.error}`);
    else {
      if (runs === 1) console.log(`\n${first.failed.length ? "MISS" : "PASS"} ${file}  ${checks.length - first.failed.length}/${checks.length}  ${first.usage.provider}/${first.usage.model} ${first.usage.ms}ms`);
      if (runs === 1 || first.failed.length) {
        console.log(`   answer    ${JSON.stringify(first.reply.answer)}  (only_questions: ${first.reply.only_questions})`);
        for (const f of first.failed) console.log(`   failed    ${f}`);
      }
    }
    results.push({ file, clean, runs, tries });
  }

  const rate = total ? passed / total : 0;
  const how = [provider, model, client && `client ${client}`, extra && `${extra} extra tasks`, runs > 1 && `${runs} runs`].filter(Boolean).join(", ");
  console.log(`\n${passed}/${total} = ${(rate * 100).toFixed(0)}% (${how}) — target 90%`);
  mkdirSync(".tmp/evals", { recursive: true });
  const out = `.tmp/evals/${new Date().toISOString().replace(/[:.]/g, "-")}-answers-${provider}.json`;
  writeFileSync(out, JSON.stringify({ provider, model, client, extra, runs, rate, results }, null, 2));
  console.log(`details: ${out}`);
  process.exitCode = rate >= 0.9 ? 0 : 1;
}

main();
