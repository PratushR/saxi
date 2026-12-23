// The Timeline's digests, the writing half (workflows/note-lib.md, Night run D): checks .tmp/timeline/plan.json and,
// with --apply, stores each digest (a newer one replaces the old). Without --apply it only prints what it would write.
// The checks and storing are lib/night/timeline.ts.
// Run: npx tsx --env-file=.env tools/timeline-apply.ts [--apply]
import { readFileSync } from "node:fs";
import { z } from "zod";
import { storeDigests, TimelinePlan } from "@/lib/night/timeline";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";

const WORKFLOW = "timeline.v1";
const WEEKDAY = /\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b/gi;

async function main() {
  const plan = TimelinePlan.parse(JSON.parse(readFileSync(".tmp/timeline/plan.json", "utf8")));
  // His note of 30 Nov, followed for one night and then forgotten: so the tool checks it.
  const byDay = plan.digests.filter((d) => d.scope === "week" && (d.story.match(WEEKDAY) ?? []).length >= 3);
  if (byDay.length) {
    throw new Error(byDay.map((d) => `week ${d.period}: its story goes day by day (${d.story.match(WEEKDAY)!.join(", ")}). `
      + "Write what got done, then what was decided; the Timeline lists its days right under it.").join("\n"));
  }
  for (const d of plan.digests) console.log(`${d.scope.padEnd(5)} ${d.period}  ${d.title} — ${d.line}${d.memories.length ? ` (+${d.memories.length} memories)` : ""}`);
  if (!process.argv.includes("--apply")) return console.log(`\nDry run: ${plan.digests.length} digests. Add --apply to store them.`);
  const db = createAdminClient();
  await storeDigests(db, await getOwnerId(db), plan.digests, WORKFLOW);
  console.log(`\nStored ${plan.digests.length} digests (${WORKFLOW}).`);
}

main().catch((e) => {
  console.error(e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n") : e instanceof Error ? e.message : e);
  process.exit(1);
});
