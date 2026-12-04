// One user's night by hand (W2, lib/night/steps.ts), or the queue the tick fills. For tests and for catching up a user.
// Run: npx tsx --env-file=.env tools/night-run.ts --user <email|id> [--dry] [--steps tidy,filing]
//      npx tsx --env-file=.env tools/night-run.ts --queue          works the night_runs queue once, here
import { asUser } from "@/lib/request-user";
import { STEPS, type Step } from "@/lib/night/steps";
import { workNightQueue } from "@/lib/night/run";
import { createAdminClient, everyUser } from "@/lib/supabase/admin";

const arg = (flag: string) => {
  const i = process.argv.indexOf(flag);
  return i > -1 ? process.argv[i + 1] : undefined;
};

async function main() {
  if (process.argv.includes("--queue")) {
    const r = await workNightQueue(Date.now() + 15 * 60_000);
    return console.log(`Ran ${r.ran} night(s)${r.more ? "; more waiting" : ""}.`);
  }
  const who = arg("--user");
  if (!who) throw new Error("usage: night-run.ts --user <email|id> [--dry] [--steps a,b] | --queue");
  const db = createAdminClient();
  let userId = who;
  if (who.includes("@")) {
    const { data, error } = await everyUser(db);
    if (error) throw error;
    userId = data.users.find((u) => u.email?.toLowerCase() === who.toLowerCase())?.id ?? "";
    if (!userId) throw new Error(`No user ${who}`);
  }
  const write = !process.argv.includes("--dry");
  const steps = (arg("--steps")?.split(",") ?? Object.keys(STEPS)) as Step[];
  await asUser(userId, async () => {
    for (const step of steps) {
      const started = Date.now();
      try {
        const r = await STEPS[step](db, userId, write);
        console.log(`✓ ${step} (${Math.round((Date.now() - started) / 1000)} s): ${JSON.stringify(r)}`);
      } catch (e) {
        console.log(`– ${step} (${Math.round((Date.now() - started) / 1000)} s): ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  });
  if (!write) console.log("Dry run: nothing was written.");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
