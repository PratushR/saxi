// Schema changes reach the database through the Supabase CLI, so its history table records which migrations ran
// (workflows/deploy.md §6). This builds the database address, never prints it, and hands the rest to the CLI, or to
// psql / pg_dump. Saxi's own database has no staging copy (his call, 2026-11-21): --dry-run first.
// The address: SUPABASE_DB_URL if set (the "Session pooler" line from the dashboard's Connect button). Otherwise it is
// built from NEXT_PUBLIC_SUPABASE_URL (the project), SUPABASE_DB_PASSWORD and SUPABASE_DB_HOST (the pooler; Frankfurt's
// when empty).
// Run: npx tsx --env-file=.env tools/db.ts migration list        which migrations the repo and the database each have
//      npx tsx --env-file=.env tools/db.ts db push --dry-run     what would be applied
//      npx tsx --env-file=.env tools/db.ts db push               apply the new migrations and record them
//      npx tsx --env-file=.env tools/db.ts psql -c "select 1"    plain SQL (also: pg_dump …)
import { spawnSync } from "node:child_process";

function address(): string {
  if (process.env.SUPABASE_DB_URL) return process.env.SUPABASE_DB_URL;
  const password = process.env.SUPABASE_DB_PASSWORD;
  const project = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!password || !project) throw new Error("Set SUPABASE_DB_URL, or SUPABASE_DB_PASSWORD with NEXT_PUBLIC_SUPABASE_URL");
  const ref = new URL(project).host.split(".")[0];
  const host = process.env.SUPABASE_DB_HOST || "aws-0-eu-central-1.pooler.supabase.com";
  return `postgresql://postgres.${ref}:${encodeURIComponent(password)}@${host}:5432/postgres`;   // session pooler
}

const url = address();
const args = process.argv.slice(2);
const direct = args[0] === "psql" || args[0] === "pg_dump";
const run = direct ? spawnSync(args[0], [url, ...args.slice(1)], { stdio: "inherit" }) : spawnSync("supabase", [...args, "--db-url", url], { stdio: "inherit" });
if (run.error) throw run.error;
process.exit(run.status ?? 1);
