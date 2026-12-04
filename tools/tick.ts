// Runs the 15-minute tick by hand, the same code /api/cron/tick runs, then prints this run's job_runs rows.
// Run: npx tsx --env-file=.env tools/tick.ts [entries activity calendar trello review nudges cleanup]
// (no names = every job). Safe on live data: each job only does what the scheduled tick would do at this moment.
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";
import { JOBS, runTick, type Job } from "@/lib/tick/run";

async function main() {
  const names = process.argv.slice(2);
  const bad = names.filter((n) => !JOBS.includes(n as Job));
  if (bad.length) throw new Error(`Unknown job ${bad.join(", ")}; pick from ${JOBS.join(", ")}`);
  const started = new Date().toISOString();
  await runTick(new Date(), names.length ? (names as Job[]) : undefined);
  const db = createAdminClient();
  const { data, error } = await db.from("job_runs").select("job, ok, stats, error, started_at, finished_at")
    .eq("user_id", await getOwnerId(db)).gte("started_at", started).order("id");
  if (error) throw error;
  for (const r of data ?? []) {
    const ms = Date.parse(r.finished_at) - Date.parse(r.started_at);
    console.log(`${r.ok ? "ok  " : "FAIL"} ${r.job.padEnd(9)} ${String(ms).padStart(5)} ms  ${r.ok ? JSON.stringify(r.stats) : r.error}`);
  }
  if (!data?.length) console.log("(no job had anything to do)");
}

main().catch((e) => { console.error(e); process.exit(1); });
