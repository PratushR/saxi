// Extraction evals: run every fixture in evals/fixtures through the real extraction code and score it.
// Run: npm run evals                       (the first model only: is the primary good enough?)
//      npm run evals -- --provider auto         (with the fallback chain)
//      npm run evals -- --model gemini-3.5-flash-lite --only 04,13
// Exits 1 below 90%. Results land in .tmp/evals/ for diffing between runs.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { extract } from "@/lib/extraction/extract";
import type { EntryKind, ExtractionContext } from "@/lib/extraction/context";
import { sayTonight } from "@/lib/extraction/order";
import { score, type Rule } from "@/evals/match";

type Fixture = {
  name: string; now: string; kind: EntryKind; transcript: string;
  open_items: ExtractionContext["openItems"]; recent_summaries?: ExtractionContext["recentSummaries"];
  notes?: ExtractionContext["notes"];
  projects?: ExtractionContext["projects"]; expect: Rule[]; forbid?: Rule[];
  order?: ExtractionContext["order"]; expect_questions?: string[]; forbid_questions?: string[];
  only_questions?: boolean;                         // what the answer step says of this recording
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
  const files = readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith("_") && (!only || only.split(",").some((n) => f.startsWith(n))));

  let passed = 0;
  let total = 0;
  let calls = 0;
  const results = [];
  for (const file of files.sort()) {
    const fx = JSON.parse(readFileSync(`${dir}/${file}`, "utf8")) as Fixture;
    const ctx: ExtractionContext = {
      now: new Date(fx.now), kind: fx.kind, projects: fx.projects ?? shared.projects,
      openItems: fx.open_items, notes: fx.notes ?? shared.notes, recentSummaries: fx.recent_summaries ?? [], order: fx.order,
    };
    try {
      calls++;
      const r = await extract(ctx, fx.transcript, { provider, model });
      if (r.projectMatch) calls++;
      const raw = r.extraction;
      r.extraction = sayTonight(raw, ctx, fx.transcript, fx.only_questions);   // as the pipeline does after its passes
      const s = score(fx.expect, fx.forbid ?? [], r.extraction.ops, r.extraction.questions, fx.expect_questions, fx.forbid_questions);
      passed += s.passed;
      total += s.total;
      const mark = s.passed === s.total ? "PASS" : "MISS";
      console.log(`\n${mark} ${file}  ${s.passed}/${s.total}  ${r.usage.provider}/${r.usage.model} ${r.usage.ms}ms`);
      for (const m of s.missing) console.log(`   missing   ${JSON.stringify(m)}`);
      for (const v of s.violations) console.log(`   forbidden ${JSON.stringify(v.rule)} <- "${v.op.title || v.op.text}"`);
      for (const e of s.extra) console.log(`   extra     ${e.op} "${e.title || e.text}" due=${e.due_date} on=${e.occurred_on}`);
      for (const q of s.notAsked) console.log(`   not asked /${q}/`);
      for (const q of s.wronglyAsked) console.log(`   asked     /${q}/`);
      for (const q of r.extraction.questions) console.log(`   question  ${q}`);
      for (const q of raw.questions) if (!r.extraction.questions.includes(q)) console.log(`   taken out ${q}`);
      const cards = (ops: typeof raw.ops) => ops.map((o) => `${o.op} "${o.title || o.item_id}" due=${o.due_date} on=${o.occurred_on}`);
      const [before, after] = [cards(raw.ops), cards(r.extraction.ops)];
      for (const c of before.filter((x) => !after.includes(x))) console.log(`   taken out ${c}`);
      for (const c of after.filter((x) => !before.includes(x))) console.log(`   by code   ${c}`);
      for (const o of r.extraction.ops) if (o.op === "plan_today" && o.text) console.log(`   pick text ${JSON.stringify(o.text)}${raw.ops.some((x) => x.text === o.text) ? "" : " (put there by code)"}`);
      for (const d of r.dropped) console.log(`   dropped   ${d.op.op} (${d.reason})`);
      if (r.fallbackFrom) console.log(`   fallback  ${r.fallbackFrom}`);
      results.push({ file, ...s, extraction: r.extraction, asked_by_model: raw.questions, usage: r.usage, dropped: r.dropped });
    } catch (e) {
      total += fx.expect.length + (fx.forbid?.length ?? 0) + (fx.expect_questions?.length ?? 0) + (fx.forbid_questions?.length ?? 0);
      console.log(`\nERROR ${file}: ${e instanceof Error ? e.message : e}`);
      results.push({ file, error: String(e) });
    }
  }

  const rate = total ? passed / total : 0;
  console.log(`\n${passed}/${total} = ${(rate * 100).toFixed(0)}% (${provider}${model ? ` ${model}` : ""}) — target 90%, ${calls} calls`);
  mkdirSync(".tmp/evals", { recursive: true });
  const out = `.tmp/evals/${new Date().toISOString().replace(/[:.]/g, "-")}-${provider}.json`;
  writeFileSync(out, JSON.stringify({ provider, model, rate, results }, null, 2));
  console.log(`details: ${out}`);
  process.exitCode = rate >= 0.9 ? 0 : 1;
}

main();
