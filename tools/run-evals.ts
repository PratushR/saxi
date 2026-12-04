// Extraction evals: run every fixture in evals/fixtures through the real extraction code and score it.
// Run: npm run evals                       (the first model only: is the primary good enough?)
//      npm run evals -- --provider auto         (with the fallback chain)
//      npm run evals -- --model gemini-3.5-flash-lite --only 04
// Exits 1 below 90%. Results land in .tmp/evals/ for diffing between runs.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { extract } from "@/lib/extraction/extract";
import type { EntryKind, ExtractionContext } from "@/lib/extraction/context";
import { score, type Rule } from "@/evals/match";

type Fixture = {
  name: string; now: string; kind: EntryKind; transcript: string;
  open_items: ExtractionContext["openItems"]; recent_summaries?: ExtractionContext["recentSummaries"];
  notes?: ExtractionContext["notes"];
  projects?: ExtractionContext["projects"]; expect: Rule[]; forbid?: Rule[];
};

const arg = (flag: string) => {
  const i = process.argv.indexOf(flag);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const provider = (arg("--provider") ?? "first") as "first" | "auto";
const model = arg("--model");
const only = arg("--only");

async function main() {
  const dir = "evals/fixtures";
  const shared = JSON.parse(readFileSync(`${dir}/_context.json`, "utf8")) as {
    projects: ExtractionContext["projects"]; notes: ExtractionContext["notes"];
  };
  const files = readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith("_") && (!only || f.startsWith(only)));

  let passed = 0;
  let total = 0;
  const results = [];
  for (const file of files.sort()) {
    const fx = JSON.parse(readFileSync(`${dir}/${file}`, "utf8")) as Fixture;
    const ctx: ExtractionContext = {
      now: new Date(fx.now), kind: fx.kind, projects: fx.projects ?? shared.projects,
      openItems: fx.open_items, notes: fx.notes ?? shared.notes, recentSummaries: fx.recent_summaries ?? [],
    };
    try {
      const r = await extract(ctx, fx.transcript, { provider, model });
      const s = score(fx.expect, fx.forbid ?? [], r.extraction.ops);
      passed += s.passed;
      total += s.total;
      const mark = s.passed === s.total ? "PASS" : "MISS";
      console.log(`\n${mark} ${file}  ${s.passed}/${s.total}  ${r.usage.provider}/${r.usage.model} ${r.usage.ms}ms`);
      for (const m of s.missing) console.log(`   missing   ${JSON.stringify(m)}`);
      for (const v of s.violations) console.log(`   forbidden ${JSON.stringify(v.rule)} <- "${v.op.title || v.op.text}"`);
      for (const e of s.extra) console.log(`   extra     ${e.op} "${e.title || e.text}" due=${e.due_date} on=${e.occurred_on}`);
      for (const d of r.dropped) console.log(`   dropped   ${d.op.op} (${d.reason})`);
      if (r.fallbackFrom) console.log(`   fallback  ${r.fallbackFrom}`);
      results.push({ file, ...s, extraction: r.extraction, usage: r.usage, dropped: r.dropped });
    } catch (e) {
      total += fx.expect.length + (fx.forbid?.length ?? 0);
      console.log(`\nERROR ${file}: ${e instanceof Error ? e.message : e}`);
      results.push({ file, error: String(e) });
    }
  }

  const rate = total ? passed / total : 0;
  console.log(`\n${passed}/${total} = ${(rate * 100).toFixed(0)}% (${provider}${model ? ` ${model}` : ""}) — target 90%`);
  mkdirSync(".tmp/evals", { recursive: true });
  const out = `.tmp/evals/${new Date().toISOString().replace(/[:.]/g, "-")}-${provider}.json`;
  writeFileSync(out, JSON.stringify({ provider, model, rate, results }, null, 2));
  console.log(`details: ${out}`);
  process.exitCode = rate >= 0.9 ? 0 : 1;
}

main();
