// The filing tidy, the writing half (workflows/note-lib.md, Night run C): the projects (create, rename, describe, aliases,
// reopen), then the tasks, sessions and ledger lines that belong elsewhere. What he filed himself is refused. A task's
// subtasks and its ledger lines move with it. Every run keeps the rows as they were in filing_runs, so --undo puts the
// newest run back in one go. The writing itself is lib/night/filing.ts.
// Run: npx tsx --env-file=.env tools/filing-apply.ts            dry run of .tmp/filing/plan.json
//      npx tsx --env-file=.env tools/filing-apply.ts --apply    writes it
//      npx tsx --env-file=.env tools/filing-apply.ts --undo     puts the newest run back
import { readFileSync } from "node:fs";
import { applyFiling, FilingPlan, undoFiling } from "@/lib/night/filing";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";

async function main() {
  const db = createAdminClient();
  const userId = await getOwnerId(db);
  if (process.argv.includes("--undo")) {
    const done = await undoFiling(db, userId);
    if (!done) return console.log("No filing tidy to undo.");
    return console.log(`Undone: the tidy of ${done.ranAt}.${done.kept ? ` ${done.kept} project(s) it made kept: something new is filed in them.` : ""}`);
  }
  const plan = FilingPlan.parse(JSON.parse(readFileSync(".tmp/filing/plan.json", "utf8")));
  const write = process.argv.includes("--apply");
  const { say, problems, counts, runId } = await applyFiling(db, userId, plan, write);
  for (const line of say) console.log(line);
  if (problems.length) {
    for (const p of problems) console.error(`✗ ${p.why}`);
    throw new Error("Nothing was written.");
  }
  const n = `${counts.projects} projects, ${counts.tasks} tasks, ${counts.sessions} sessions, ${counts.ledger} ledger lines`;
  console.log(write ? `Written (run ${runId}): ${n}.` : `Dry run: ${n}. Add --apply to write.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
