// The Timeline's digests, the reading half (workflows/note-lib.md, Night run D): writes .tmp/timeline/pull.json with
// every day, week, month and year since his first capture, the digest each already has, and in full what happened on
// the ones that need one (no digest yet; the period running now or just ended; everything with --all). Claude writes
// .tmp/timeline/plan.json; tools/timeline-apply.ts stores it. The reading itself is lib/night/timeline.ts.
// Run: npx tsx --env-file=.env tools/timeline-pull.ts [--all]
import { mkdirSync, writeFileSync } from "node:fs";
import { pullTimeline } from "@/lib/night/timeline";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";

async function main() {
  const db = createAdminClient();
  const out = await pullTimeline(db, await getOwnerId(db), { all: process.argv.includes("--all") });
  mkdirSync(".tmp/timeline", { recursive: true });
  writeFileSync(".tmp/timeline/pull.json", JSON.stringify(out, null, 1));
  const count = (l: { need: boolean }[]) => l.filter((x) => x.need).length;
  console.log(`.tmp/timeline/pull.json since ${out.since}: to write ${count(out.day)} days, ${count(out.week)} weeks, ${count(out.month)} months, ${count(out.year)} years`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
