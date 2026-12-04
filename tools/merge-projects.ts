// Fold a duplicate project into the real one: events and items move, the old name becomes an alias,
// the duplicate is deleted. One transaction (merge_projects() in Postgres).
// Run: npx tsx --env-file=.env tools/merge-projects.ts --from "Sakshi app" --into "Sakshi"
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";

const arg = (flag: string) => {
  const i = process.argv.indexOf(flag);
  return i > -1 ? process.argv[i + 1] : undefined;
};

async function main() {
  const from = arg("--from");
  const into = arg("--into");
  if (!from || !into) throw new Error('usage: merge-projects.ts --from "<duplicate>" --into "<keep>"');

  const db = createAdminClient();
  const userId = await getOwnerId(db);
  const { data: projects, error } = await db.from("projects").select("id, name").eq("user_id", userId);
  if (error) throw error;
  const find = (name: string) => {
    const hits = projects.filter((p) => p.name.toLowerCase() === name.toLowerCase());
    if (hits.length !== 1) throw new Error(`expected one project named "${name}", found ${hits.length}`);
    return hits[0].id as string;
  };

  const res = await db.rpc("merge_projects", { p_from: find(from), p_into: find(into) });
  if (res.error) throw res.error;
  console.log(`merged "${from}" into "${into}":`, res.data);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
