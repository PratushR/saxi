// Notes from debriefs, the writing half (Upgrades A5): new notes land in New (the librarian files them), additions go
// to the end of a note. Never changes words already in a note; every change keeps the note's old text in its History.
// The writing itself is lib/night/debrief.ts.
// Run: npx tsx --env-file=.env tools/debrief-apply.ts            dry run: prints what it would write
//      npx tsx --env-file=.env tools/debrief-apply.ts --apply    writes it, and moves the "read up to" mark
import { readFileSync } from "node:fs";
import { applyDebriefNotes, DebriefPlan } from "@/lib/night/debrief";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";

async function main() {
  const apply = process.argv.includes("--apply");
  const plan = DebriefPlan.parse(JSON.parse(readFileSync(".tmp/debrief/plan.json", "utf8")));
  const db = createAdminClient();
  const lines = await applyDebriefNotes(db, await getOwnerId(db), plan, apply);
  for (const l of lines) console.log(l);
  if (!apply) return console.log(`Dry run. ${plan.create.length} new, ${plan.append.length} additions. Add --apply to write.`);
  console.log(`Written: ${plan.create.length} new notes, ${plan.append.length} additions. Read up to ${plan.until}.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
