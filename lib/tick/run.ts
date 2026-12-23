// The 15-minute tick (pg_cron → /api/cron/tick, BUILD_PLAN "Scheduler"): every job for every user, each user in their
// own time zone, 10 users side by side. A job that did something writes a job_runs row; each fails soft: one throwing
// never stops the next, and capture never waits on any.
// The route hands people out in parts of PART, one call each (tickPeople, runTick's `part`), so no call has to fit
// everyone inside its 300 s. Each part leaves one tick_runs row: people, done, cut off.
import type { SupabaseClient } from "@supabase/supabase-js";
import { forgetPastTrials } from "@/lib/account";
import { ACTIVITY_KEEP_DAYS, fileActivity, nameQuietSessions } from "@/lib/autotrack/file";
import { billingOpen } from "@/lib/billing/dodo";
import { syncCalendar } from "@/lib/calendar/sync";
import { lifecycleEmails } from "@/lib/lifecycle";
import { storeMonth, storeWeek } from "@/lib/review/load";
import { queueNight } from "@/lib/night/run";
import { ownAudio, processEntry } from "@/lib/pipeline/process-entry";
import { referralCheck } from "@/lib/referrals";
import { asUser, withUser } from "@/lib/request-user";
import { kept } from "@/lib/oops";
import { createAdminClient } from "@/lib/supabase/admin";
import { addDays, dayOfWeek, dayStart, localDay, onDayAt } from "@/lib/time";
import { pollTrello } from "@/lib/trello";
import { billingCheck, planEmails, trialNotice } from "@/lib/trial";
import { sendNudges, type Settings } from "./nudges";

export const JOBS = ["entries", "activity", "calendar", "trello", "review", "nudges", "trial", "billing", "referrals", "emails", "night", "cleanup"] as const;
export type Job = (typeof JOBS)[number];

const STUCK_MS = 5 * 60_000;
const KEEP_RUNS_DAYS = 14;
const KEEP_HISTORY_DAYS = 30;                                 // as long as the Trash keeps a note
const DAY_MS = 86_400_000;

/** Runs one job and logs it; a job that returns null had nothing to do (a feed not connected) and leaves no row. */
async function job(db: SupabaseClient, userId: string, name: Job, run: () => Promise<object | null>) {
  const started = new Date().toISOString();
  try {
    const stats = await run();
    if (stats === null) return;
    await db.from("job_runs").insert({ user_id: userId, job: name, started_at: started, finished_at: new Date().toISOString(), ok: true, stats });
  } catch (e) {
    console.error(`tick ${name}:`, (e instanceof Error ? e.message : String(e)).slice(0, 1000));
    // The row is the person's to read: provider and database wording stays in the server log, except for the owner (W5).
    await db.from("job_runs").insert({ user_id: userId, job: name, started_at: started, finished_at: new Date().toISOString(), ok: false, error: kept(e).slice(0, 1000) });
  }
}

/** Recordings that never finished: uploaded but never picked up, or stuck mid-run, for 5+ minutes; 3 tries at most. */
async function retryEntries(db: SupabaseClient, userId: string, now: Date) {
  const { data, error } = await db.from("entries").select("id").eq("user_id", userId)
    .in("status", ["uploaded", "transcribing", "extracting"]).lt("updated_at", new Date(now.getTime() - STUCK_MS).toISOString())
    .lt("attempts", 3).order("created_at").limit(3);
  if (error) throw error;
  for (const e of data ?? []) await processEntry(e.id);
  return data?.length ? { retried: data.length } : null;
}

/**
 * On the review day, once its time has passed: build the week's review, once. One built earlier that day (a /review
 * pull in Claude Code before the time) is built again, so it covers the whole week; its written take is kept.
 */
async function weeklyReview(db: SupabaseClient, s: Settings, now: Date) {
  const today = localDay(now);
  const at = onDayAt(today, s.weekly_review_at ?? "18:00");
  if (dayOfWeek(today) !== (s.weekly_review_dow ?? 0) || now < at) return null;
  const { data, error } = await db.from("reviews").select("built_at:content->>built_at").eq("user_id", s.user_id).eq("period", "week")
    .eq("period_end", today).maybeSingle();
  if (error) throw error;
  if (data && Date.parse(String(data.built_at ?? "")) >= at.getTime()) return null;
  const built = await storeWeek(db, s.user_id, today, s.stale_after_days ?? 7);
  return { week_ending: today, done: built.content.counts.done };
}

/** On the 1st (after 04:00, when the month has ended): build the month before's review, once (A9). */
async function monthlyReview(db: SupabaseClient, s: Settings, now: Date) {
  const today = localDay(now);
  if (today.slice(8) !== "01") return null;
  const start = `${addDays(today, -1).slice(0, 7)}-01`;
  const { data, error } = await db.from("reviews").select("built_at:content->>built_at").eq("user_id", s.user_id).eq("period", "month")
    .eq("period_start", start).maybeSingle();
  if (error) throw error;
  if (data && Date.parse(String(data.built_at ?? "")) >= dayStart(today).getTime()) return null;   // one built before the month ended is built again
  const built = await storeMonth(db, s.user_id, start, s.stale_after_days ?? 7);
  return { month: start, done: built.content.counts.done };
}

/**
 * A person's history past 30 days. Tidy runs hold the full text of every note they touched (37 kB each on average),
 * so they and filing runs go, except the newest of each: Undo always has its run. Merges nobody can answer any more
 * go too; an undone one stays as a pair, so the two notes are never merged again (lib/night/tidy.ts), without the text.
 */
export async function pruneHistory(db: SupabaseClient, userId: string, now: Date) {
  const before = new Date(now.getTime() - KEEP_HISTORY_DAYS * DAY_MS).toISOString();
  const gone = { tidy_runs: 0, filing_runs: 0, night_runs: 0, merges: 0 };
  // Night runs keep what each step did, with note and task titles in it; the newest stays (the next night starts from it).
  for (const [table, key, at] of [["librarian_runs", "tidy_runs", "ran_at"], ["filing_runs", "filing_runs", "ran_at"], ["night_runs", "night_runs", "created_at"]] as const) {
    const newest = await db.from(table).select("id").eq("user_id", userId).order(at, { ascending: false }).limit(1).maybeSingle();
    if (newest.error) throw newest.error;
    if (!newest.data) continue;
    const old = await db.from(table).delete({ count: "exact" }).eq("user_id", userId).lt(at, before).neq("id", newest.data.id);
    if (old.error) throw old.error;
    gone[key] = old.count ?? 0;
  }
  const merges = await db.from("note_merges").delete({ count: "exact" }).eq("user_id", userId).lt("merged_at", before).or("answer.is.null,answer.eq.keep");
  if (merges.error) throw merges.error;
  gone.merges = merges.count ?? 0;
  const undone = await db.from("note_merges").update({ added: "" }).eq("user_id", userId).lt("merged_at", before).eq("answer", "undo").neq("added", "");
  if (undone.error) throw undone.error;
  return gone;
}

/**
 * Once a day after 04:00: recordings past the retention setting leave Storage (only finished ones: applied, answered,
 * archived; anything waiting keeps its audio), and old job_runs and history go.
 */
async function cleanup(db: SupabaseClient, s: Settings, now: Date) {
  const { data: ran, error } = await db.from("job_runs").select("id").eq("user_id", s.user_id).eq("job", "cleanup").eq("ok", true)
    .gte("started_at", dayStart(localDay(now)).toISOString()).limit(1);
  if (error) throw error;
  if (ran?.length) return null;
  let audio = 0;
  if (s.audio_retention_days) {
    const before = new Date(now.getTime() - s.audio_retention_days * 86_400_000).toISOString();
    const old = await db.from("entries").select("id, audio_path").eq("user_id", s.user_id).in("status", ["applied", "answered", "archived"])
      .not("audio_path", "is", null).lt("created_at", before).limit(200);
    if (old.error) throw old.error;
    const rows = (old.data ?? []).filter((r) => ownAudio(s.user_id, r.audio_path));   // the path is theirs to write: never delete outside their folder (W5)
    if (rows.length) {
      const gone = await db.storage.from("audio").remove(rows.map((r) => r.audio_path as string));
      if (gone.error) throw gone.error;
      const cleared = await db.from("entries").update({ audio_path: null }).in("id", rows.map((r) => r.id));
      if (cleared.error) throw cleared.error;
      audio = rows.length;
    }
  }
  const runs = await db.from("job_runs").delete().eq("user_id", s.user_id).lt("started_at", new Date(now.getTime() - KEEP_RUNS_DAYS * DAY_MS).toISOString());
  if (runs.error) throw runs.error;
  // The PC's window titles, 90 days: a filing run deletes them too, but only when there is something new to file, so
  // someone who stopped the watcher kept their last 90 days for good (W5).
  const windows = await db.from("activity").delete().eq("user_id", s.user_id).lt("ended_at", new Date(now.getTime() - ACTIVITY_KEEP_DAYS * DAY_MS).toISOString());
  if (windows.error) throw windows.error;
  return { recordings_deleted: audio, ...(await pruneHistory(db, s.user_id, now)) };
}

/** Users whose jobs run side by side; each user's own jobs stay in order. */
const BATCH = 10;
/** How long a batch waits for one person. A person takes ~0.6 s; three stuck recordings being retried can take two minutes. */
const USER_MS = 150_000;
/** People per call of the tick route. Today a person takes ~0.6 s (95%: 1.8 s), so 50 fit many times over. TICK_PART tunes it (load tests). */
export const PART = Number(process.env.TICK_PART) || 50;
const PAGE = 1000;                                            // the API returns at most this many rows per request
const COLUMNS = "user_id, timezone, morning_brief_at, debrief_nudge_at, weekly_review_dow, weekly_review_at, stale_after_days, audio_retention_days, disconnect_days, order_on, tracking_seen_at, tracking_paused_until";
type Person = Settings & { timezone: string };

/** Everyone the tick works for, in a fixed order, cut into parts of `size`. */
export async function tickPeople(db: SupabaseClient = createAdminClient(), size = PART): Promise<string[][]> {
  const ids: string[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db.from("settings").select("user_id").order("user_id").range(from, from + PAGE - 1);
    if (error) throw error;
    ids.push(...(data ?? []).map((r) => r.user_id as string));
    if ((data ?? []).length < PAGE) break;
  }
  const parts: string[][] = [];
  for (let i = 0; i < ids.length; i += size) parts.push(ids.slice(i, i + size));
  return parts;
}

/** One part of the tick: these people, until `deadline` (ms). Without it: everyone, and the once-a-tick work too. */
export type TickPart = { users: string[]; part: number; parts: number; deadline: number };

export async function runTick(now = new Date(), only?: Job[], part?: TickPart) {
  const db = createAdminClient();
  const people = async (): Promise<Person[]> => {
    const all: Person[] = [];
    for (const ids of part ? [part.users] : await tickPeople(db, 200)) {
      const { data, error } = await db.from("settings").select(COLUMNS).in("user_id", ids).order("user_id");
      if (error) throw error;
      all.push(...((data ?? []) as Person[]));
    }
    return all;
  };
  const [listed, admins] = await Promise.all([people(), db.from("user_roles").select("user_id").eq("role", "admin")]);
  if (admins.error) throw admins.error;
  const owners = new Set((admins.data ?? []).map((r) => r.user_id as string));
  // Read & export mode (live billing only): people whose trial or plan has ended get no AI jobs. spend() would stop
  // each call anyway; skipping keeps their recordings waiting untouched and the job log quiet.
  // ponytail: the list comes back 1,000 at most; past that, the rest are tried and stopped by spend().
  const ended = billingOpen() ? await db.rpc("users_without_access") : null;
  if (ended?.error) console.error("tick: users_without_access", ended.error.message);
  const lapsed = new Set((ended?.data ?? []) as string[]);
  const want = (j: Job) => !only || only.includes(j);
  let queued = false;                                         // a night run was queued: the caller starts the night route
  const forUser = (s: Person) => withUser({ id: s.user_id, tz: s.timezone, owner: owners.has(s.user_id) }, async () => {
    const u = s.user_id;
    const ai = !lapsed.has(u);
    if (want("entries") && ai) await job(db, u, "entries", () => retryEntries(db, u, now));
    if (want("activity") && ai) await job(db, u, "activity", async () => {
      const did = { ...(await fileActivity(u, now.getTime())), ...(await nameQuietSessions(db, u, now.getTime())) };
      return did.filed || did.named ? did : null;
    });
    if (want("calendar")) await job(db, u, "calendar", () => syncCalendar(db, u, now));
    if (want("trello")) await job(db, u, "trello", () => pollTrello(db, u, now));
    if (want("review")) await job(db, u, "review", () => weeklyReview(db, s, now));
    if (want("review")) await job(db, u, "review", () => monthlyReview(db, s, now));
    if (want("nudges")) await job(db, u, "nudges", () => sendNudges(db, s, now));
    if (want("trial")) await job(db, u, "trial", () => trialNotice(db, u, now));
    if (want("trial")) await job(db, u, "trial", () => planEmails(db, u, now));
    if (want("billing")) await job(db, u, "billing", () => billingCheck(db, u, now));
    // Tips by email (W4): only while they have access, so nobody whose trial ended is nudged back by these.
    if (want("emails") && ai) await job(db, u, "emails", () => lifecycleEmails(db, s, now));
    // Night runs (W2). ponytail: the owner keeps his Claude Code routine until the in-app run passes the evals
    // (DEPLOY_PLAN §3.8); then drop the owners check and turn his routine off.
    if (want("night") && ai && !owners.has(u)) await job(db, u, "night", async () => {
      const night = await queueNight(db, u, now);
      queued ||= Boolean(night);
      return night;
    });
    if (want("cleanup")) await job(db, u, "cleanup", () => cleanup(db, s, now));
  });
  // Whoever is last when the time runs out changes every tick: the list starts one batch further each time.
  const turn = listed.length ? (Math.floor(now.getTime() / 900_000) * BATCH) % listed.length : 0;
  const users = [...listed.slice(turn), ...listed.slice(0, turn)];
  const log = await db.from("tick_runs").insert({ started_at: new Date().toISOString(), part: part?.part ?? 1, parts: part?.parts ?? 1, people: users.length })
    .select("id").single();
  if (log.error) console.error("tick: tick_runs", log.error.message);
  // One person's jobs get USER_MS; after that the batch stops waiting for them (their work carries on behind it), so
  // a feed, a push service or a huge account that hangs can't hold up the people batched with them (W5).
  const within = async (s: Person) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((say) => { timer = setTimeout(() => say("late"), USER_MS); });
    const how = await Promise.race([forUser(s).then(() => "done" as const), late]);
    clearTimeout(timer);
    if (how === "late") console.error(`tick: ${s.user_id} is taking over ${USER_MS / 1000} s; going on without waiting`);
  };
  let done = 0;
  for (; done < users.length; done += BATCH) {
    if (part && Date.now() > part.deadline) break;            // out of time: the rest wait for the next tick
    await Promise.all(users.slice(done, done + BATCH).map(within));
  }
  done = Math.min(done, users.length);
  if (log.data) await db.from("tick_runs").update({ finished_at: new Date().toISOString(), done, cut_off: users.length - done }).eq("id", log.data.id);
  if (!part) await tickOnce(now, only);
  return { people: users.length, done, cut_off: users.length - done, queued };
}

/**
 * The work that happens once a tick, not once per part.
 * Referral rewards, one friend at a time: side by side, two friends of one person would each add their days to the
 * same end date (grantDays reads the end, then writes) and one reward would be lost.
 * ponytail: everyone who ever joined with a code is asked every tick (two small reads each), in one call, 1,000 at
 * most; skip those with both rewards landed once there are thousands.
 */
export async function tickOnce(now = new Date(), only?: Job[], deadline = Infinity) {
  const db = createAdminClient();
  if (!only || only.includes("referrals")) {
    const invited = await db.from("accounts").select("user_id").not("referred_by", "is", null).order("user_id").limit(PAGE);
    if (invited.error) throw invited.error;
    for (const f of invited.data ?? []) {
      if (Date.now() > deadline) break;
      const id = f.user_id as string;
      await asUser(id, () => job(db, id, "referrals", () => referralCheck(db, id, now))).catch((e) => console.error("tick referrals:", e));
    }
  }
  // Once a day (the first tick after 00:00 UTC), for everyone at once: the tick's own log, usage counters (a day's
  // caps, keyed by user or scrambled IP) past a week, payment deliveries (they hold the buyer's name and email) past a year.
  if ((!only || only.includes("cleanup")) && now.getUTCHours() === 0 && now.getUTCMinutes() < 15) {
    const ago = (days: number) => new Date(now.getTime() - days * DAY_MS).toISOString();
    for (const gone of await Promise.all([
      db.from("tick_runs").delete().lt("started_at", ago(KEEP_RUNS_DAYS)),
      db.from("usage_counters").delete().lt("updated_at", ago(7)),
      db.from("billing_events").delete().lt("received_at", ago(365)),
      forgetPastTrials(db, now),          // where a deleted account's trial ended, kept 12 months (lib/account.ts)
    ])) if (gone.error) console.error("tick: daily prune", gone.error.message);
    // Recordings under a folder that is nobody's account any more (an upload still on its way while the account was deleted).
    const orphans = await db.rpc("orphan_audio", { p_limit: 500 });
    if (orphans.error) console.error("tick: orphan recordings", orphans.error.message);
    else if ((orphans.data as string[] | null)?.length) {
      const swept = await db.storage.from("audio").remove(orphans.data as string[]);
      if (swept.error) console.error("tick: orphan recordings", swept.error.message);
      else console.info(`tick: removed ${swept.data.length} recordings of deleted accounts`);
    }
  }
}
