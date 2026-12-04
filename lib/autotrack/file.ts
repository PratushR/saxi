// Automatic time tracking, the server half: the PC's settled activity becomes time sessions marked auto. Runs after
// each upload from the watcher and whenever the Time screen loads; one run at a time per user (a claim on settings).
// His own sessions (the timer, time he added) win: only the time around them is filed.
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { generateJsonWithFallback } from "@/lib/ai/json";
import { briefSection, FILING } from "@/lib/brief";
import { loadJson, personalPrompt } from "@/lib/prompts";
import { asUser } from "@/lib/request-user";
import { createAdminClient } from "@/lib/supabase/admin";
import { localDay, toTimeInput, weekday } from "@/lib/time";
import { pickProject, summarizeSession, type Project } from "@/lib/timer/summarize";
import {
  appName, cleanTitle, clip, makeRoom, MIN_MS, SETTLE_MS, stretches, subtract, tile, toLines, type Activity, type Span,
} from "./activity";

const CLAIM_MS = 3 * 60_000;             // a run that died leaves its claim; the next one takes over after this
const FIRST_LOOK_MS = 24 * 3_600_000;    // the very first run files at most the last day
const GIVE_UP_MS = 2 * 3_600_000;        // if the model hasn't gone through by then, file it plainly
const KEEP_DAYS = 90;                    // raw window titles are kept this long; the sessions stay
export const ACTIVITY_KEEP_DAYS = KEEP_DAYS;
const FIX_DAYS = 60;                     // his project fixes on filed sessions are remembered this long (A11)

const ms = (iso: string) => Date.parse(iso);
const iso = (t: number) => new Date(t).toISOString();

const Filed = z.object({
  blocks: z.array(z.object({
    first_line: z.number(), last_line: z.number(),
    title: z.string().trim().min(1).transform((s) => s.slice(0, 120)),
    summary: z.string().trim(), project_id: z.string(), new_project_name: z.string().trim().transform((s) => s.slice(0, 60)),
    item_id: z.string().default(""),
  })).min(1),
});

type Draft = { started_at: string; ended_at: string; title: string; summary: string | null; project_id: string | null; project_suggestion: string | null; item_id?: string | null; ai_status: "ok" | "failed"; models: Record<string, unknown> };

/** His word on where work goes: the brief's filing rules, the filed sessions he moved himself, and the day's planned tasks. */
export type Guidance = { rules: string; fixes: string[]; tasks?: { id: string; title: string; project: string; project_id: string | null }[] };

/** What the model reads for one piece of a stretch. */
export function activityMessage(lines: ReturnType<typeof toLines>, projects: Project[], recent: string[], guide: Guidance = { rules: "", fixes: [] }) {
  const day = localDay(new Date(lines[0].start));
  return [
    `DAY: ${weekday(day)} ${day} (times are his local time)`,
    `PROJECTS: ${JSON.stringify(projects)}`,
    `FILING RULES (from the brief):\n${guide.rules || "(none yet)"}`,
    `THEIR FIXES: ${JSON.stringify(guide.fixes)}`,
    `TODAY'S TASKS: ${JSON.stringify((guide.tasks ?? []).map(({ id, title, project }) => ({ id, title, project })))}`,
    `RECENT: ${JSON.stringify(recent)}`,
    `ACTIVITY (${lines.length} lines):`,
    ...lines.map((l, i) => `${i + 1}  ${toTimeInput(new Date(l.start))}-${toTimeInput(new Date(l.end))}  ${Math.max(1, Math.round((l.end - l.start) / 60_000))}m  ${appName(l.app)} · ${cleanTitle(l.title) || "(no title)"}${l.screen ? `  · seen: ${l.screen}` : ""}`),
  ].join("\n");
}

/** One piece of activity → sessions named and filed by the model. Throws when no provider went through. */
async function sessionsFor(events: Activity[], piece: Span, projects: Project[], recent: string[], guide: Guidance): Promise<Draft[]> {
  const lines = toLines(events);
  if (!lines.length) return [];
  const prompt = await personalPrompt("file-activity.v6");
  const { value, usage, fallbackFrom } = await generateJsonWithFallback(
    // Filing runs in the background, so it can think a little: better names than the minimal level gives.
    { system: prompt.body, user: activityMessage(lines, projects, recent, guide), schema: loadJson<object>("file-activity.v4.schema.json"), thinking: "low" },
    (text) => Filed.parse(JSON.parse(text)),
    // EXTRACT_MODEL for the owner too, not OWNER_MODEL: Sonnet filed his last 40 sessions worse (26/40 at low
    // thinking, 27/40 at medium, against Flash-Lite's 31/40, docs/CLAUDE_PLAN.md, 2026-12-02).
    { primary: process.env.EXTRACT_MODEL },
  );
  const blocks = tile(value.blocks, lines, piece);
  if (!blocks.length) throw new Error("The model's blocks covered nothing");
  return Promise.all(blocks.map(async (b) => {
    const models: Record<string, unknown> = { file: { ...usage, prompt: prompt.id, fallback_from: fallbackFrom, lines: lines.length } };
    // A block on one of the day's tasks carries the task, and the task's project wins (as on a timer started on it).
    const task = (guide.tasks ?? []).find((t) => t.id === b.item_id);
    const picked = task?.project_id ? { project_id: task.project_id, project_suggestion: null }
      : await pickProject(b.project_id, b.new_project_name, projects, models);
    return { started_at: iso(b.start), ended_at: iso(b.end), title: b.title, summary: b.summary || null, ...picked, item_id: task?.id ?? null, ai_status: "ok" as const, models };
  }));
}

/** When the model won't go through: one session named after the window it spent the most time on. */
function plainSession(events: Activity[], piece: Span, why: string): Draft {
  const top = toLines(events).sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
  const title = top ? [appName(top.app), cleanTitle(top.title)].filter(Boolean).join(": ").slice(0, 120) : "On the computer";
  return { started_at: iso(piece.start), ended_at: iso(piece.end), title, summary: null, project_id: null, project_suggestion: null, ai_status: "failed", models: { file: { error: why.slice(0, 500) } } };
}

/** Files every settled stretch since the last run. Returns how many sessions it made; 0 when another run holds the claim. */
export function fileActivity(userId: string, now = Date.now()): Promise<{ filed: number }> {
  return asUser(userId, () => fileAsOwner(userId, now));   // the PC's upload has no login: as the user, or no caps
}

async function fileAsOwner(userId: string, now: number): Promise<{ filed: number }> {
  const db = createAdminClient();
  const claim = await db.from("settings").update({ activity_claimed_at: iso(now) }).eq("user_id", userId)
    .or(`activity_claimed_at.is.null,activity_claimed_at.lt."${iso(now - CLAIM_MS)}"`)
    .select("activity_filed_until").maybeSingle();
  if (claim.error) throw claim.error;
  if (!claim.data) return { filed: 0 };

  let filedUntil = claim.data.activity_filed_until ? ms(claim.data.activity_filed_until) : now - FIRST_LOOK_MS;
  let filed = 0;
  try {
    const { data: rows, error } = await db.from("activity").select("app, title, screen, started_at, ended_at")
      .eq("user_id", userId).gt("ended_at", iso(filedUntil)).order("started_at").limit(5000);
    if (error) throw error;
    const settled = stretches(rows ?? []).filter((s) => s.end <= now - SETTLE_MS);
    if (!settled.length) return { filed };

    const [projects, recent, settings, fixed] = await Promise.all([
      db.from("projects").select("id, name, aliases, description").eq("user_id", userId).eq("status", "active").order("name"),
      db.from("time_sessions").select("title, project_id").eq("user_id", userId).not("title", "is", null)
        .order("started_at", { ascending: false }).limit(15),
      db.from("settings").select("brief").eq("user_id", userId).maybeSingle(),
      db.from("time_sessions").select("title, project_id").eq("user_id", userId).eq("auto", true).not("models->fixed_by_him", "is", null)
        .gte("started_at", iso(now - FIX_DAYS * 86_400_000)).order("started_at", { ascending: false }).limit(60),
    ]);
    const known = (projects.data ?? []).map((p) => ({ ...p, aliases: p.aliases ?? [] }));
    // "title → project", so the same work keeps going to the same project
    const titles = (recent.data ?? []).map((r) => {
      const project = known.find((p) => p.id === r.project_id)?.name;
      return project ? `${r.title} → ${project}` : (r.title as string);
    });
    const guide: Guidance = {
      rules: briefSection(settings.data?.brief, FILING),
      fixes: (fixed.data ?? []).map((r) => `${r.title} → ${known.find((p) => p.id === r.project_id)?.name ?? "No project"}`),
    };

    for (const st of settled) {
      const span = { start: Math.max(st.start, filedUntil), end: st.end };
      const { data: mine, error: mineError } = await db.from("time_sessions").select("started_at, ended_at")
        .eq("user_id", userId).eq("auto", false).lt("started_at", iso(span.end))
        .or(`ended_at.is.null,ended_at.gt."${iso(span.start)}"`);
      if (mineError) throw mineError;
      const busy = (mine ?? []).map((s) => ({ start: ms(s.started_at), end: s.ended_at ? ms(s.ended_at) : Infinity }));

      const drafts: Draft[] = [];
      const day = localDay(new Date(span.start));
      const dayGuide = { ...guide, tasks: await plannedTasks(db, userId, day, known) };
      for (const piece of subtract(span, busy).filter((p) => p.end - p.start >= MIN_MS)) {
        const events = clip(st.events, piece);
        try {
          drafts.push(...(await sessionsFor(events, piece, known, titles, dayGuide)));
        } catch (e) {
          if (now - st.end < GIVE_UP_MS) return { filed };     // try again on the next run; nothing is lost
          drafts.push(plainSession(events, piece, e instanceof Error ? e.message : String(e)));
        }
      }
      if (drafts.length) {
        const { error: insertError } = await db.from("time_sessions").insert(drafts.map((d) => ({ ...d, user_id: userId, auto: true })));
        if (insertError) throw insertError;
        filed += drafts.length;
      }
      filedUntil = st.end;
      const { error: moveError } = await db.from("settings").update({ activity_filed_until: iso(filedUntil) }).eq("user_id", userId);
      if (moveError) throw moveError;
    }
    await db.from("activity").delete().eq("user_id", userId).lt("ended_at", iso(now - KEEP_DAYS * 86_400_000));
    return { filed };
  } finally {
    await db.from("settings").update({ activity_claimed_at: null }).eq("user_id", userId);
  }
}

/** The tasks he planned for a day (Upgrades B5): its picks, then open tasks due that day. */
async function plannedTasks(db: SupabaseClient, userId: string, day: string, projects: Project[]) {
  const [picks, due] = await Promise.all([
    db.from("focus").select("item:items(id, title, project_id, status)").eq("user_id", userId).eq("day", day).order("rank"),
    db.from("items").select("id, title, project_id, status").eq("user_id", userId).eq("status", "open").eq("due_date", day).limit(20),
  ]);
  if (picks.error) throw picks.error;
  if (due.error) throw due.error;
  const rows = [...(picks.data ?? []).map((p) => p.item as unknown as { id: string; title: string; project_id: string | null; status: string } | null), ...(due.data ?? [])]
    .filter((t): t is { id: string; title: string; project_id: string | null; status: string } => Boolean(t));
  const seen = new Set<string>();
  return rows.filter((t) => !seen.has(t.id) && seen.add(t.id)).map((t) => ({
    id: t.id, title: t.title, project_id: t.project_id, project: projects.find((p) => p.id === t.project_id)?.name ?? "",
  }));
}

/**
 * Room for one of his own sessions (added, or its start or end moved): auto sessions inside [from, to) go, the ones
 * sticking out are trimmed. Runs as him (RLS); `except` is the session being moved.
 */
export async function clearAuto(db: SupabaseClient, from: string, to: string, except?: string) {
  let q = db.from("time_sessions").select("id, started_at, ended_at").eq("auto", true).lt("started_at", to).gt("ended_at", from);
  if (except) q = q.neq("id", except);
  const { data, error } = await q;
  if (error) throw error;
  const { remove, change } = makeRoom(data ?? [], Date.parse(from), Date.parse(to));
  if (remove.length) {
    const r = await db.from("time_sessions").delete().in("id", remove);
    if (r.error) throw r.error;
  }
  for (const { id, ...times } of change) {
    const r = await db.from("time_sessions").update(times).eq("id", id);
    if (r.error) throw r.error;
  }
}

const QUIET_AFTER_MS = 10 * 60_000;      // he has this long after stopping to give his own words
const QUIET_MIN_MS = 3 * 60_000;         // shorter sessions with no words stay as they are

/**
 * His own sessions that ended with no words and no title get one from what the PC saw while they ran: the same
 * summariser as his words, fed the windows instead (summarize-session.v2). A session on a task keeps the task's name
 * and gets the summary and, if it has none, a project. Only empty fields are filled; a session the PC saw nothing of
 * is marked so it isn't looked at again. `days`: how far back to look (the tick: 3).
 */
export async function nameQuietSessions(db: SupabaseClient, userId: string, now = Date.now(), days = 3): Promise<{ named: number }> {
  const { data: quiet, error } = await db.from("time_sessions").select("id, started_at, ended_at, project_id, item_id, item:items(title)")
    .eq("user_id", userId).eq("auto", false).is("title", null).is("models", null)
    .or("description.is.null,description.eq.")
    .not("ended_at", "is", null).lt("ended_at", iso(now - QUIET_AFTER_MS)).gt("ended_at", iso(now - days * 86_400_000))
    .order("started_at").limit(5);
  if (error) throw error;
  const long = (quiet ?? []).filter((s) => ms(s.ended_at!) - ms(s.started_at) >= QUIET_MIN_MS);
  if (!long.length) return { named: 0 };
  const { data: projects, error: pError } = await db.from("projects").select("id, name, aliases, description").eq("user_id", userId).eq("status", "active");
  if (pError) throw pError;
  const known = (projects ?? []).map((p) => ({ ...p, aliases: p.aliases ?? [] }));

  let named = 0;
  for (const s of long) {
    const span = { start: ms(s.started_at), end: ms(s.ended_at!) };
    const { data: rows, error: aError } = await db.from("activity").select("app, title, screen, started_at, ended_at")
      .eq("user_id", userId).lt("started_at", s.ended_at!).gt("ended_at", s.started_at).order("started_at").limit(2000);
    if (aError) throw aError;
    const lines = toLines(clip(rows ?? [], span), 80);
    if (!lines.length) {
      await db.from("time_sessions").update({ models: { quiet: "the PC saw nothing" } }).eq("id", s.id);
      continue;
    }
    const seen = lines.map((l) => `${toTimeInput(new Date(l.start))} ${Math.max(1, Math.round((l.end - l.start) / 60_000))}m ${appName(l.app)} · ${cleanTitle(l.title) || "(no title)"}${l.screen ? ` · seen: ${l.screen}` : ""}`);
    const task = (s.item as unknown as { title: string } | null)?.title;
    const r = await summarizeSession(
      `(He gave no words${task ? `; he started it on the task "${task}"` : ""}. What his computer showed during the session, in order:)\n${seen.join("\n")}`,
      (span.end - span.start) / 1000, known,
    );
    const { error: uError } = await db.from("time_sessions").update({
      ...(!s.item_id && { title: r.title }), summary: r.summary, ai_status: "ok", models: { ...r.models, quiet: "named from the PC" },
      ...(!s.project_id && { project_id: r.project_id, project_suggestion: r.project_suggestion }),
    }).eq("id", s.id).is("title", null);
    if (uError) throw uError;
    named += 1;
  }
  return { named };
}
