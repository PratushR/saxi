// Saxi's brief, the reading half (Upgrades A3; workflows/note-lib.md, Night run): writes .tmp/brief/pull.json with
// what the brief is written from: projects, open tasks and goals, 30 days of debrief summaries, 7 days of time by
// project, the librarian's topic summaries, the sessions he refiled himself, and the current brief.
// Claude writes .tmp/brief/brief.md from it; tools/brief-apply.ts stores that. The reading itself is lib/night/brief.ts.
// Run: npx tsx --env-file=.env tools/brief-pull.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { pullBrief } from "@/lib/night/brief";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";

async function main() {
  const db = createAdminClient();
  const out = await pullBrief(db, await getOwnerId(db));
  mkdirSync(".tmp/brief", { recursive: true });
  writeFileSync(".tmp/brief/pull.json", JSON.stringify(out, null, 1));
  console.log(`.tmp/brief/pull.json: ${out.projects.length} projects, ${out.open_items.length} open items, ${out.debriefs_30_days.length} debriefs, ${out.pc_filed_30_days.length} PC sessions (${out.pc_filed_30_days.filter((s) => "his_fix_from" in s).length} he refiled); current brief ${out.current_brief.text.length} chars`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
