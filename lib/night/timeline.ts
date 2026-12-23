// The Timeline's digests (workflows/note-lib.md, Night run D), for any user: every day, week, month and year since their
// first capture with the digest it has, what happened on the ones that need one, and storing new digests. Shared by
// tools/timeline-*.ts and the in-app night run.
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { opNameOnly } from "@/lib/dashboard";
import { addDays, dayStart, localDay, timeOfDay } from "@/lib/time";
import { monthStart, periodKey, yearStart, type Scope } from "@/lib/timeline";
import { secondsByProject, sessionSeconds, type Session } from "@/lib/timer/session";

const LEDGER = ["win", "done", "decision", "idea", "note", "pushed", "created", "meeting"];
const hours = (s: number) => Math.round((s / 3600) * 10) / 10;
const clip = (s: string | null | undefined, n: number) => ((s ?? "").length > n ? `${s!.slice(0, n)}…` : s ?? "");

export async function pullTimeline(db: SupabaseClient, userId: string, opts: { all?: boolean } = {}) {
  const all = Boolean(opts.all);
  const today = localDay();
  const yesterday = addDays(today, -1);

  const [firstEntry, firstSession] = await Promise.all([
    db.from("entries").select("entry_day").eq("user_id", userId).not("entry_day", "is", null).order("entry_day").limit(1).maybeSingle(),
    db.from("time_sessions").select("started_at").eq("user_id", userId).order("started_at").limit(1).maybeSingle(),
  ]);
  const starts = [firstEntry.data?.entry_day as string | undefined, firstSession.data && localDay(new Date(firstSession.data.started_at))].filter(Boolean) as string[];
  const since = starts.sort()[0] ?? today;
  const from = dayStart(since).toISOString();

  // ponytail: everything since the first capture in one read each; page these once there are years of data.
  const [projects, sessions, entries, events, notes, digests] = await Promise.all([
    db.from("projects").select("id, name").eq("user_id", userId),
    db.from("time_sessions").select("id, started_at, ended_at, title, summary, project_id, auto, item:items(title)").eq("user_id", userId)
      .gte("started_at", from).not("ended_at", "is", null).order("started_at").limit(5000),
    db.from("entries").select("id, kind, entry_day, summary").eq("user_id", userId).in("status", ["applied", "answered"]).gte("entry_day", since).order("created_at"),
    db.from("events").select("occurred_on, type, text, project_id, source, external_ref").eq("user_id", userId).in("type", LEDGER).gte("occurred_on", since).order("created_at").limit(5000),
    db.from("notes").select("created_at, title, archived, note_meta(title)").eq("user_id", userId).is("trashed_at", null).gte("created_at", from),
    db.from("timeline_digests").select("scope, period, title, line, story, memories, written_at").eq("user_id", userId),
  ]);
  for (const r of [projects, sessions, entries, events, notes, digests]) if (r.error) throw r.error;

  const name = new Map((projects.data ?? []).map((p) => [p.id as string, p.name as string]));
  const rows = (sessions.data ?? []) as unknown as (Session & { summary: string | null; auto: boolean })[];
  const have = new Map((digests.data ?? []).map((d) => [`${d.scope}:${d.period}`, d]));
  const byProject = (days: string[]) => Object.fromEntries(secondsByProject(rows, days).map(([id, s]) => [name.get(id) ?? "No project", hours(s)]));
  // A day's practice counts from Reps (app/api/reps): for its story only, never its title or line, and no reason by
  // themselves to write a day's words.
  const fromReps = (e: { source: string; external_ref: string | null }) => e.source === "system" && Boolean(e.external_ref?.startsWith("reps:"));
  const practice = (events.data ?? []).filter(fromReps);
  const ledger = (events.data ?? []).filter((e) => !opNameOnly(e.text) && !fromReps(e));
  const ledgerLine = (e: (typeof ledger)[number]) => `${e.type}: ${e.text}${e.project_id ? ` [${name.get(e.project_id)}]` : ""}`;

  const days: string[] = [];
  for (let d = since; d <= today; d = addDays(d, 1)) days.push(d);
  const onDay = (d: string) => {
    const reps = practice.filter((e) => e.occurred_on === d).map((e) => e.text);
    return {
      debriefs: (entries.data ?? []).filter((e) => e.entry_day === d).map((e) => ({ kind: e.kind, summary: e.summary })),
      ledger: ledger.filter((e) => e.occurred_on === d).map(ledgerLine),
      ...(reps.length > 0 && { practice: reps }),
      sessions: rows.filter((s) => localDay(new Date(s.started_at)) === d).map((s) =>
        `${timeOfDay(s.started_at)} ${Math.round(sessionSeconds(s) / 60)}m ${s.title || s.item?.title || "(untitled)"} [${name.get(s.project_id ?? "") ?? "No project"}]${s.auto && s.summary ? ` — ${clip(s.summary, 160)}` : ""}`),
      notes: (notes.data ?? []).filter((n) => localDay(new Date(n.created_at)) === d)
        .map((n) => n.title || (n.note_meta as { title?: string } | null)?.title || "").filter(Boolean),
    };
  };
  const empty = (m: ReturnType<typeof onDay>) => !m.debriefs.length && !m.ledger.length && !m.sessions.length && !m.notes.length;
  const keys = (scope: Scope) => [...new Set(days.map((d) => periodKey(scope, d)))];
  const daysOf = (scope: Scope, key: string) => days.filter((d) => periodKey(scope, d) === key);
  // Needs one: none yet, or still running (or just ended: a late debrief can change it), or `all`.
  const needs = (scope: Scope, key: string) => all || !have.has(`${scope}:${key}`) || key === periodKey(scope, today) || key === periodKey(scope, yesterday);
  const digest = (scope: Scope, key: string) => {
    const d = have.get(`${scope}:${key}`);
    return d ? { title: d.title, line: d.line, ...(scope === "day" ? {} : { story: d.story }), written_at: d.written_at } : null;
  };

  return {
    today, since,
    day: days.map((d) => {
      const m = onDay(d);
      const need = !empty(m) && needs("day", d);
      return { period: d, need, have: digest("day", d), hours: byProject([d]), ...(need ? m : {}) };
    }).filter((d) => d.need || d.have || Object.keys(d.hours).length),
    week: keys("week").map((k) => ({
      period: k, need: needs("week", k), have: digest("week", k), hours: byProject(daysOf("week", k)),
      // What got done and decided: its days' words alone made every week read day by day.
      ledger: ledger.filter((e) => periodKey("week", e.occurred_on) === k && ["done", "win", "decision"].includes(e.type)).map(ledgerLine),
    })),
    month: keys("month").map((k) => ({
      period: k, need: needs("month", k), have: digest("month", k), hours: byProject(daysOf("month", k)),
      wins: ledger.filter((e) => monthStart(e.occurred_on) === k && (e.type === "win" || e.type === "decision")).map((e) => `${e.occurred_on} ${e.type}: ${e.text}`),
    })),
    year: keys("year").map((k) => ({ period: k, need: needs("year", k), have: digest("year", k), hours: byProject(daysOf("year", k)), months: keys("month").filter((m) => yearStart(m) === k) })),
  };
}
export type TimelinePull = Awaited<ReturnType<typeof pullTimeline>>;

const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const plain = (max: number) => z.string().trim().max(max).refine((s) => !/\b(overdue|failed|missed|streaks?)\b/i.test(s), "Saxi never says overdue, failed, missed or streak");

export const Digest = z.object({
  scope: z.enum(["day", "week", "month", "year"]),
  period: DAY,
  title: plain(60).pipe(z.string().min(1)),
  line: plain(160).pipe(z.string().min(1)),
  story: plain(1200).default(""),
  memories: z.array(z.object({ day: DAY, text: plain(140).pipe(z.string().min(1)) })).max(5).default([]),
}).superRefine((d, ctx) => {
  if (periodKey(d.scope, d.period) !== d.period) ctx.addIssue({ code: "custom", message: `${d.scope} ${d.period}: a ${d.scope} starts on ${periodKey(d.scope, d.period)}` });
  if (d.memories.length && (d.scope === "day" || d.scope === "week")) ctx.addIssue({ code: "custom", message: `${d.scope} ${d.period}: memories are for months and years` });
  if (d.period > localDay()) ctx.addIssue({ code: "custom", message: `${d.scope} ${d.period}: starts after today` });
});
export type Digest = z.infer<typeof Digest>;
export const TimelinePlan = z.object({ digests: z.array(Digest).min(1) });

/** Stores digests (a newer one replaces the older); `workflow` is the prompt or workflow that wrote them. */
export async function storeDigests(db: SupabaseClient, userId: string, digests: Digest[], workflow: string) {
  const dupes = digests.map((d) => `${d.scope}:${d.period}`).filter((k, i, a) => a.indexOf(k) !== i);
  if (dupes.length) throw new Error(`Written twice: ${dupes.join(", ")}`);
  const now = new Date().toISOString();
  const { error } = await db.from("timeline_digests").upsert(digests.map((d) => ({ ...d, user_id: userId, workflow, written_at: now })));
  if (error) throw error;
}
