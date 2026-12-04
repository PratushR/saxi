// The load test of DEPLOY_PLAN §3.12 C: made-up people on a TEST project, then the app's own code under load.
// It refuses to run against the live project: start it only with the test project's settings file.
//   T="npx tsx --env-file=.tmp/w5/test-app.env tools/load-test.ts"
//   $T seed [500]     made-up people (zz-load-<n>@example.com), each with projects, tasks, picks, sessions, notes, debriefs
//   $T tick [ISO]     the 15-minute tick for everyone, in parts of 50 side by side as the route starts them → time per part
//   $T notes          every person saves 5 notes and opens their list, 50 at a time, signed in as themselves
//   $T debriefs       every person applies a debrief of 5 cards (the database half of a debrief), 50 at a time
//   $T ai [20]        a few real debriefs through Gemini, side by side (needs GEMINI_API_KEY and the model names; costs cents)
// Times are measured from this computer, so every database call carries the trip to the database's region: the
// numbers are an upper bound on what the app sees from next to the database.
import { createHmac } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { processEntry } from "@/lib/pipeline/process-entry";
import { createAdminClient } from "@/lib/supabase/admin";
import { runTick, tickOnce, tickPeople } from "@/lib/tick/run";

const LIVE = "tltzxlqkqcuhnfsnoaqf";
const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", REF = process.env.TEST_REF ?? "";
if (!REF || REF === LIVE || !URL_.includes(REF) || URL_.includes(LIVE)) throw new Error("tools/load-test.ts runs only against a test project (TEST_REF in its own settings file), never live");
const db = createAdminClient();

const ZONES = ["Asia/Kolkata", "Europe/Berlin", "Europe/London", "America/New_York", "America/Los_Angeles", "Asia/Singapore"];
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const day = (ms: number) => iso(ms).slice(0, 10);
const words = (n: number, seed: number) => Array.from({ length: n }, (_, i) => ["plan", "ship", "review", "call", "draft", "fix", "notes", "client", "budget", "idea", "walk", "sleep"][(i * 7 + seed) % 12]).join(" ");

/** Runs `fn` over `items`, `size` at a time; returns each call's milliseconds and the errors. */
async function pool<T>(items: T[], size: number, fn: (item: T, i: number) => Promise<void>) {
  const ms: number[] = [], errors: string[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    for (let i = next++; i < items.length; i = next++) {
      const t = Date.now();
      try { await fn(items[i], i); ms.push(Date.now() - t); } catch (e) { errors.push(e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e)); }
    }
  }));
  return { ms: ms.sort((a, b) => a - b), errors };
}
const stats = (label: string, r: { ms: number[]; errors: string[] }, wall: number) => {
  const at = (p: number) => r.ms[Math.min(r.ms.length - 1, Math.floor(r.ms.length * p))] ?? 0;
  console.log(`${label}: ${r.ms.length} ok, ${r.errors.length} errors · half under ${at(0.5)} ms, 95% under ${at(0.95)} ms, slowest ${at(1)} ms · ${(wall / 1000).toFixed(1)} s in all (${Math.round(r.ms.length / (wall / 1000))} a second)`);
  for (const e of [...new Set(r.errors)].slice(0, 5)) console.log(`   error: ${e.slice(0, 200)}`);
};
const must = <T,>(r: { data: T; error: { message: string } | null }, what: string): T => { if (r.error) throw new Error(`${what}: ${r.error.message}`); return r.data; };
const bulk = async (table: string, rows: Record<string, unknown>[]) => { for (let i = 0; i < rows.length; i += 500) must(await db.from(table).insert(rows.slice(i, i + 500)), table); };

async function people(): Promise<string[]> {
  return (await tickPeople(db, 100_000))[0] ?? [];
}

/** A login token for a made-up person, signed with the test project's own secret: no sign-in calls, no rate limits. */
function tokenFor(userId: string) {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: userId, role: "authenticated", aud: "authenticated", iat: now, exp: now + 3600 })}`;
  return `${body}.${createHmac("sha256", process.env.TEST_JWT_SECRET!).update(body).digest("base64url")}`;
}
const as = (userId: string): SupabaseClient => createClient(URL_, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
  global: { headers: { Authorization: `Bearer ${tokenFor(userId)}` } }, auth: { persistSession: false, autoRefreshToken: false },
});

async function seed(n: number) {
  const t0 = Date.now();
  const have = (await people()).length;
  const made = await pool(Array.from({ length: Math.max(0, n - have) }, (_, i) => have + i), 10, async (i) => {
    const r = await db.auth.admin.createUser({ email: `zz-load-${i}@example.com`, email_confirm: true, user_metadata: { timezone: ZONES[i % ZONES.length], full_name: `Load ${i}` } });
    if (r.error) throw r.error;
  });
  stats("sign-ups", made, Date.now() - t0);
  const ids = await people();
  const fresh = (must(await db.from("projects").select("user_id").in("user_id", ids.slice(0, 200)).limit(1), "projects") ?? []).length === 0 ? ids : [];
  if (!fresh.length) return console.log(`${ids.length} people; their rows are already there`);

  const now = Date.now();
  const rows = { projects: [] as Record<string, unknown>[], entries: [] as Record<string, unknown>[], items: [] as Record<string, unknown>[], focus: [] as Record<string, unknown>[],
    time_sessions: [] as Record<string, unknown>[], events: [] as Record<string, unknown>[], notes: [] as Record<string, unknown>[], consents: [] as Record<string, unknown>[] };
  fresh.forEach((u, n_) => {
    const projects = [0, 1, 2].map(() => crypto.randomUUID());
    projects.forEach((id, i) => rows.projects.push({ id, user_id: u, name: ["Work", "Home", "Health"][i] }));
    const entries = Array.from({ length: 6 }, () => crypto.randomUUID());
    entries.forEach((id, i) => rows.entries.push({ id, user_id: u, kind: "debrief", source: "text", status: "applied", transcript: words(110, n_ + i), summary: words(14, i),
      entry_day: day(now - (i + 1) * DAY), created_at: iso(now - (i + 1) * DAY), applied_at: iso(now - (i + 1) * DAY + 60_000) }));
    const items = Array.from({ length: 24 }, () => crypto.randomUUID());
    items.forEach((id, i) => rows.items.push({ id, user_id: u, title: `${words(4, n_ + i)} ${i}`, project_id: projects[i % 3], parent_id: i >= 20 ? items[0] : null,
      status: i % 4 === 3 ? "done" : "open", due_date: i < 3 ? day(now) : i < 6 ? day(now + 2 * DAY) : null, created_from_entry: i < 6 ? entries[i] : null }));
    for (const d of [day(now - DAY), day(now), day(now + DAY)]) [1, 2, 3].forEach((rank) => rows.focus.push({ user_id: u, day: d, rank, item_id: items[rank] }));
    for (let i = 0; i < 40; i++) {
      const start = now - (i % 10 + 1) * DAY + (i % 4) * 2 * 3_600_000;
      rows.time_sessions.push({ user_id: u, started_at: iso(start), ended_at: iso(start + 50 * 60_000), title: words(3, i), project_id: projects[i % 3], item_id: i % 5 === 0 ? items[i % 20] : null });
    }
    for (let i = 0; i < 30; i++) rows.events.push({ user_id: u, occurred_on: day(now - (i % 7) * DAY), type: ["done", "win", "idea", "note", "created"][i % 5], text: words(8, i),
      item_id: i % 3 === 0 ? items[i % 20] : null, project_id: projects[i % 3], entry_id: entries[i % 6], source: "debrief" });
    for (let i = 0; i < 15; i++) rows.notes.push({ id: crypto.randomUUID(), user_id: u, title: words(3, n_ + i), body: words(250, n_ + i), created_at: iso(now - i * DAY), updated_at: iso(now - i * DAY) });
    for (const kind of ["terms", "ai"]) rows.consents.push({ user_id: u, kind, granted: true, version: "load-test" });
  });
  for (const [table, list] of Object.entries(rows)) { await bulk(table, list); console.log(`${table}: ${list.length} rows`); }
  // Reminders at times that fall due through the day, and a weekly review day, as real settings have.
  must(await db.from("settings").update({ morning_brief_at: "08:30", debrief_nudge_at: "21:00", weekly_review_dow: new Date(now).getUTCDay(), weekly_review_at: "00:05" }).in("user_id", fresh.slice(0, 500)), "settings");
  console.log(`seeded ${fresh.length} people in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}

async function tick(at?: string) {
  const now = at ? new Date(at) : new Date();
  const parts = await tickPeople(db);
  console.log(`tick at ${now.toISOString()} for ${parts.flat().length} people in ${parts.length} parts`);
  const started = iso(Date.now());
  const t0 = Date.now();
  const deadline = t0 + 270_000;                                 // the route's own budget per part
  const done = await Promise.all(parts.map(async (users, i) => {
    const t = Date.now();
    const r = await runTick(now, undefined, { users, part: i + 1, parts: parts.length, deadline });
    return { part: i + 1, ms: Date.now() - t, ...r };
  }));
  await tickOnce(now, undefined, deadline);
  const wall = Date.now() - t0;
  for (const d of done) console.log(`  part ${String(d.part).padStart(2)}: ${d.people} people, ${d.done} done, ${d.cut_off} cut off, ${(d.ms / 1000).toFixed(1)} s`);
  const jobs = must(await db.from("job_runs").select("job, ok, error").gte("started_at", started).limit(1000), "job_runs") as { job: string; ok: boolean; error: string | null }[];
  const by = new Map<string, { ok: number; no: number }>();
  for (const j of jobs) { const b = by.get(j.job) ?? { ok: 0, no: 0 }; if (j.ok) b.ok++; else b.no++; by.set(j.job, b); }
  console.log(`all parts: ${(wall / 1000).toFixed(1)} s · slowest part ${(Math.max(...done.map((d) => d.ms)) / 1000).toFixed(1)} s of 270 · cut off ${done.reduce((n, d) => n + d.cut_off, 0)}`);
  console.log(`jobs that did something (first 1,000 rows): ${[...by].map(([j, b]) => `${j} ${b.ok}${b.no ? ` (+${b.no} with an error)` : ""}`).join(" · ") || "none"}`);
  for (const e of [...new Set(jobs.filter((j) => !j.ok).map((j) => `${j.job}: ${j.error}`))].slice(0, 5)) console.log(`   error: ${e.slice(0, 200)}`);
}

async function notes() {
  const ids = await people();
  const t0 = Date.now();
  const saved = await pool(ids, 50, async (u, i) => {
    const me = as(u), now = iso(Date.now());
    const five = Array.from({ length: 5 }, (_, k) => ({ id: crypto.randomUUID(), title: `sync ${k}`, body: words(200, i + k), created_at: now, updated_at: now }));
    must(await me.rpc("save_notes", { p_notes: five }), "save_notes");
  });
  stats("5 notes saved", saved, Date.now() - t0);
  const t1 = Date.now();
  const opened = await pool(ids, 50, async (u) => {
    const rows = must(await as(u).from("notes").select("id, title, body, archived, trashed_at, updated_at").order("updated_at", { ascending: false }).limit(1000), "notes") as { id: string }[];
    if (rows.length < 20) throw new Error(`only ${rows.length} notes came back`);
  });
  stats("notes opened (every note of theirs)", opened, Date.now() - t1);
  const other = must(await as(ids[0]).from("notes").select("user_id").neq("user_id", ids[0]).limit(1), "isolation");
  console.log(`a person asking for other people's notes gets ${(other ?? []).length} rows`);
}

async function debriefs() {
  const ids = await people();
  const op = (o: Record<string, string>) => ({ op: "", item_id: "", note_id: "", project_id: "", new_project_name: "", kind: "none", title: "", text: "", due_date: "", occurred_on: "", committed_to: "", why: "", reopen_if: "", confidence: "high", evidence: "", ...o });
  const t0 = Date.now();
  const applied = await pool(ids, 50, async (u, i) => {
    const me = as(u);
    const entry = must(await me.from("entries").insert({ kind: "debrief", source: "text", transcript: words(120, i), status: "needs_review", entry_day: day(Date.now()) }).select("id").single(), "entry") as { id: string };
    const open = must(await me.from("items").select("id").eq("status", "open").limit(1), "items") as { id: string }[];
    const r = must(await me.rpc("apply_extraction", { p_entry_id: entry.id, p_ops: [
      op({ op: "complete_item", item_id: open[0].id, title: "done one" }),
      op({ op: "create_item", kind: "task", title: `load task ${i}`, due_date: day(Date.now() + DAY) }),
      op({ op: "log_win", text: "shipped the thing" }),
      op({ op: "capture_idea", text: "an idea worth keeping" }),
      op({ op: "create_note", title: `load note ${i}`, text: words(60, i) }),
    ] }), "apply_extraction") as { applied: number };
    if (r.applied !== 5) throw new Error(`applied ${r.applied} of 5`);
  });
  stats("debrief applied (entry + 5 cards)", applied, Date.now() - t0);
}

async function ai(n: number) {
  if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY must be in the settings file for this one");
  const ids = (await people()).slice(0, n);
  const said = "Today I finished the budget draft and sent it to the client. I still need to call the bank tomorrow. I had an idea: a weekly walk with the team. What should I do first tomorrow?";
  const entries = must(await db.from("entries").insert(ids.map((u) => ({ user_id: u, kind: "debrief", source: "text", transcript: said, status: "uploaded" }))).select("id"), "entries") as { id: string }[];
  const t0 = Date.now();
  const ran = await pool(entries, n, async (e) => {
    await processEntry(e.id);
    const row = must(await db.from("entries").select("status, error").eq("id", e.id).single(), "entry") as { status: string; error: string | null };
    if (!["needs_review", "answered", "applied"].includes(row.status)) throw new Error(`${row.status}: ${row.error ?? ""}`);
  });
  stats(`real debriefs through Gemini, ${n} side by side`, ran, Date.now() - t0);
  const cards = must(await db.from("entries").select("extraction").in("id", entries.map((e) => e.id)), "cards") as { extraction: { ops?: unknown[]; reply?: { answer?: string } } | null }[];
  console.log(`cards per debrief: ${cards.map((c) => c.extraction?.ops?.length ?? 0).join(",")} · with a spoken answer: ${cards.filter((c) => c.extraction?.reply?.answer).length}`);
}

async function main() {
  const [what, arg] = process.argv.slice(2);
  if (what === "seed") return seed(Number(arg) || 500);
  if (what === "tick") return tick(arg);
  if (what === "notes") return notes();
  if (what === "debriefs") return debriefs();
  if (what === "ai") return ai(Number(arg) || 20);
  throw new Error("seed [n] · tick [ISO time] · notes · debriefs · ai [n]");
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
