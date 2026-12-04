// The filing tidy, the reading half (his note of 31 Oct: projects "too broad", tasks "20% accurate"; workflows/note-lib.md,
// Night run C): writes .tmp/filing/pull.json with everything a project decides: the projects (what each holds, how
// busy it is), the tasks, the sessions and the ledger lines of the last day(s), the brief's filing rules and what he
// filed himself. Claude writes .tmp/filing/plan.json; tools/filing-apply.ts writes it (and undoes it).
// The reading itself is lib/night/filing.ts.
// Run: npx tsx --env-file=.env tools/filing-pull.ts [--days 1 | --all]
import { mkdirSync, writeFileSync } from "node:fs";
import { pullFiling } from "@/lib/night/filing";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";

const arg = (flag: string) => {
  const i = process.argv.indexOf(flag);
  return i > -1 ? process.argv[i + 1] : undefined;
};

async function main() {
  const db = createAdminClient();
  const out = await pullFiling(db, await getOwnerId(db), { days: Number(arg("--days")) || 1, all: process.argv.includes("--all") });
  mkdirSync(".tmp/filing", { recursive: true });
  writeFileSync(".tmp/filing/pull.json", JSON.stringify(out, null, 1));
  const none = (rows: { project: string }[]) => rows.filter((r) => !r.project).length;
  console.log(`.tmp/filing/pull.json (${out.window === "everything" ? "everything" : `${out.window[0]} to ${out.window[1]}`}): ${out.projects.length} projects, ` +
    `${out.tasks.length} tasks (${none(out.tasks)} in none), ${out.sessions.length} sessions (${none(out.sessions)} in none), ` +
    `${out.ledger.length} ledger lines, ${out.suggestions.length} suggested projects`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
