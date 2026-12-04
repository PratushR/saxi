// Saxi's brief, the writing half (Upgrades A3): stores the brief Claude wrote into settings.brief. The debrief, the
// spoken answers and the PC filer read it from there. The storing itself is lib/night/brief.ts.
// Run: npx tsx --env-file=.env tools/brief-apply.ts .tmp/brief/brief.md
import { readFileSync } from "node:fs";
import { briefSection, FILING } from "@/lib/brief";
import { storeBrief } from "@/lib/night/brief";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error("Name the brief's file, e.g. .tmp/brief/brief.md");
  const text = readFileSync(file, "utf8");
  if (!briefSection(text, FILING)) console.warn(`No "## ${FILING[0]}" section: the PC filer will get no rules.`);
  const db = createAdminClient();
  const brief = await storeBrief(db, await getOwnerId(db), text);
  console.log(`Stored the brief: ${brief.split(/\s+/).length} words, ${brief.length} characters.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
