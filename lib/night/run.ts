// Night runs for every user (W2, DEPLOY_PLAN §3.8): the tick queues one night_runs row per user once their 03:00 has
// passed and they did something since their last run; /api/cron/night claims rows (skip locked), 10 users side by side,
// and works through the steps within the function's time budget. A step done is saved at once, so a run cut short by
// the time limit carries on where it stopped (claim_night_runs takes it back after 6 quiet minutes; 3 tries).
import type { SupabaseClient } from "@supabase/supabase-js";
import { asUser } from "@/lib/request-user";
import { createAdminClient } from "@/lib/supabase/admin";
import { addDays, localDay, onDayAt } from "@/lib/time";
import { AiPausedError, UsageCapError } from "@/lib/usage";
import { STEPS, type Step } from "./steps";

const WINDOW_MS = 6 * 3_600_000;              // queued from 03:00 to 09:00 their time; a night the tick never saw waits for the next
const FIRST_LOOK_MS = 2 * 86_400_000;
const BATCH = 10;
export const STEP_BUDGET_MS = 110_000;        // a step isn't started with less time than this left

/** The night (the Saxi day the 03:00 closes) that's due now in the current user's zone, or null outside 03:00–09:00. */
export function nightDue(now: Date): string | null {
  const today = localDay(now);
  const night = now >= onDayAt(today, "03:00") ? today : addDays(today, -1);
  return now.getTime() - onDayAt(night, "03:00").getTime() < WINDOW_MS ? night : null;
}

/** Anything they did since `since`: a note written or changed, a recording, a timed or tracked session, a task touched. */
async function didSomething(db: SupabaseClient, userId: string, since: string) {
  const found = await Promise.all([
    db.from("notes").select("id").eq("user_id", userId).gt("updated_at", since).limit(1),
    db.from("entries").select("id").eq("user_id", userId).gt("created_at", since).limit(1),
    db.from("time_sessions").select("id").eq("user_id", userId).gt("started_at", since).limit(1),
    db.from("items").select("id").eq("user_id", userId).gt("updated_at", since).limit(1),
  ]);
  for (const r of found) if (r.error) throw r.error;
  return found.some((r) => (r.data ?? []).length > 0);
}

/** The tick's job (in the user's zone): queues tonight's run when it's due and they did something. Null: nothing to do. */
export async function queueNight(db: SupabaseClient, userId: string, now: Date) {
  const night = nightDue(now);
  if (!night) return null;
  const { data: last, error } = await db.from("night_runs").select("night, created_at").eq("user_id", userId)
    .order("night", { ascending: false }).limit(1).maybeSingle();
  if (error) throw error;
  if (last && last.night >= night) return null;
  if (!(await didSomething(db, userId, last?.created_at ?? new Date(now.getTime() - FIRST_LOOK_MS).toISOString()))) return null;
  const { error: e } = await db.from("night_runs").insert({ user_id: userId, night });
  if (e && e.code !== "23505") throw e;                       // another tick queued it first
  return e ? null : { queued: night };
}

type Row = { id: string; user_id: string; night: string; steps: Record<string, { done?: boolean; ok?: boolean }>; tries: number };

/** One user's night: every step not done yet, in order, each failing soft; stops early only for the time budget or their AI being off. */
async function runOne(db: SupabaseClient, row: Row, deadline: number) {
  const steps = { ...row.steps };
  await asUser(row.user_id, async () => {
    for (const step of Object.keys(STEPS) as Step[]) {
      if (steps[step]?.done) continue;
      if (Date.now() > deadline - STEP_BUDGET_MS) {             // out of time: back in the queue, this try not counted
        await db.from("night_runs").update({ status: "queued", steps, tries: Math.max(0, row.tries - 1) }).eq("id", row.id);
        return;
      }
      const started = Date.now();
      try {
        steps[step] = { done: true, ok: true, ms: Date.now() - started, ...(await STEPS[step](db, row.user_id, true)) } as never;
        (steps[step] as { ms: number }).ms = Date.now() - started;
      } catch (e) {
        const message = (e instanceof Error ? e.message : String(e)).slice(0, 500);
        steps[step] = { done: true, ok: false, ms: Date.now() - started, error: message } as never;
        if (e instanceof AiPausedError || e instanceof UsageCapError) {
          for (const s of Object.keys(STEPS)) steps[s] ??= { done: true, ok: false, error: message } as never;
          break;
        }
      }
      await db.from("night_runs").update({ steps }).eq("id", row.id);
    }
    const failed = Object.entries(steps).filter(([, s]) => s.ok === false).map(([k]) => k);
    await db.from("night_runs").update({
      status: "done", finished_at: new Date().toISOString(), steps, error: failed.length ? `didn't go through: ${failed.join(", ")}` : null,
    }).eq("id", row.id);
  }).catch(async (e) => {                                       // asUser itself (their settings) didn't load: try again later
    await db.from("night_runs").update({ status: "queued", error: String(e instanceof Error ? e.message : e).slice(0, 500) }).eq("id", row.id);
  });
}

/** Works the queue until it's empty or the time is nearly up. Returns whether rows may still be waiting. */
export async function workNightQueue(deadline: number): Promise<{ ran: number; more: boolean }> {
  const db = createAdminClient();
  let ran = 0;
  while (Date.now() < deadline - STEP_BUDGET_MS) {
    const { data, error } = await db.rpc("claim_night_runs", { p_limit: BATCH });
    if (error) throw error;
    const rows = (data ?? []) as Row[];
    if (!rows.length) return { ran, more: false };
    await Promise.all(rows.map((r) => runOne(db, r, deadline)));
    ran += rows.length;
  }
  return { ran, more: true };
}

/** Whether any night run is waiting (queued, or running and maybe cut short). */
export async function nightsWaiting() {
  const { data, error } = await createAdminClient().from("night_runs").select("id").in("status", ["queued", "running"]).limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

/** Starts /api/cron/night on this deployment (it answers 202 at once and works in the background). */
export async function kickNight(origin: string) {
  const res = await fetch(`${origin}/api/cron/night`, { method: "POST", headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } });
  if (res.status !== 202) console.error("night kick:", res.status);
}
