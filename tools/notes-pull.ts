// The librarian's reading (docs/NOTES_PLAN.md, workflows/note-lib.md): writes .tmp/notes/pull.json with the topics,
// every new or changed note in full, and a one-line index of all the others. The reading itself is lib/night/tidy.ts,
// shared with the in-app night run.
// Run: npx tsx --env-file=.env tools/notes-pull.ts            new and changed notes
//      npx tsx --env-file=.env tools/notes-pull.ts --all      every note counts as changed (/note-lib deep)
//      npx tsx --env-file=.env tools/notes-pull.ts --ids a,b  prints those notes in full (older notes that look related)
import { mkdirSync, writeFileSync } from "node:fs";
import { pullNotes } from "@/lib/night/tidy";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";
import { localDay } from "@/lib/time";

const arg = (flag: string) => {
  const i = process.argv.indexOf(flag);
  return i > -1 ? process.argv[i + 1] : undefined;
};

async function main() {
  const db = createAdminClient();
  const userId = await getOwnerId(db);
  const { pull: out, waiting, full } = await pullNotes(db, userId, { all: process.argv.includes("--all") });

  const ids = arg("--ids");
  if (ids) {
    console.log(JSON.stringify(full(ids.split(",").map((s) => s.trim())), null, 2));
    return;
  }

  mkdirSync(".tmp/notes", { recursive: true });
  writeFileSync(".tmp/notes/pull.json", JSON.stringify(out, null, 2));
  const last = out.last_run;
  const since = last ? ` since the tidy of ${localDay(new Date(last.ran_at))}${last.undone_at ? " (undone)" : ""}` : " (first tidy)";
  console.log(`${out.changed.length} new or changed${since} · ${out.index.length} others in the index · ${out.topics.length} topics and threads · ${out.unformatted.length} walls of text to format`);
  if (waiting) console.log(`${waiting} still transcribing or empty: left for the next tidy`);
  console.log("Wrote .tmp/notes/pull.json");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
