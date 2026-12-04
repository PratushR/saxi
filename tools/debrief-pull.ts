// Notes from debriefs, the reading half (Upgrades A5; workflows/note-lib.md, Night run): writes .tmp/debrief/pull.json
// with every debrief applied since the last run: its transcript, what it put on the ledger, and the notes it made or
// added to, in full. Claude writes .tmp/debrief/plan.json for what those notes left out or wrote thinly;
// tools/debrief-apply.ts writes it. The reading itself is lib/night/debrief.ts.
// Run: npx tsx --env-file=.env tools/debrief-pull.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { pullDebriefs } from "@/lib/night/debrief";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";

async function main() {
  const db = createAdminClient();
  const { notes_touched, ...out } = await pullDebriefs(db, await getOwnerId(db));
  mkdirSync(".tmp/debrief", { recursive: true });
  writeFileSync(".tmp/debrief/pull.json", JSON.stringify(out, null, 1));
  console.log(`.tmp/debrief/pull.json: ${out.debriefs.length} debriefs applied since ${out.since}, ${notes_touched} notes they touched`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
