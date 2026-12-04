// Your notes as an Obsidian vault (docs/NOTES_PLAN.md step 3), for GEFN or a backup. Layout: lib/notes/vault.ts.
// Run: npx tsx --env-file=.env tools/notes-export.ts --vault "<folder>"
// It writes .md files into the folder (making it if needed) and overwrites files of the same name; it never deletes
// anything, so an existing vault keeps your own extra files.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fromRow, type Note, type NoteMeta, type Topic } from "@/lib/notes/model";
import { vaultFiles } from "@/lib/notes/vault";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";

const arg = (flag: string) => {
  const i = process.argv.indexOf(flag);
  return i > -1 ? process.argv[i + 1] : undefined;
};

async function main() {
  const folder = arg("--vault");
  if (!folder) throw new Error('usage: notes-export.ts --vault "<folder>"');
  const db = createAdminClient();
  const userId = await getOwnerId(db);
  // ponytail: one select per table (PostgREST returns at most 1,000 rows); page these past ~1,000 notes.
  const [notes, metas, topics] = await Promise.all([
    db.from("notes").select("*").eq("user_id", userId).is("trashed_at", null),
    db.from("note_meta").select("note_id, topic_id, topic_by, title, related, seen_at").eq("user_id", userId),
    db.from("note_topics").select("id, kind, name, summary, sources, summary_at, archived, updated_at").eq("user_id", userId),
  ]);
  for (const r of [notes, metas, topics]) if (r.error) throw r.error;

  const files = vaultFiles({
    notes: (notes.data as Note[]).map(fromRow),
    meta: new Map((metas.data as (NoteMeta & { note_id: string })[]).map(({ note_id, ...m }) => [note_id, m])),
    topics: topics.data as Topic[],
  });
  const root = resolve(folder);
  for (const f of files) {
    const path = join(root, f.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, f.text);
  }
  console.log(`Wrote ${files.length} files to ${root}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
