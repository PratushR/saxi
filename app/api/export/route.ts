import { ledgerMarkdown } from "@/lib/export";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getUserId } from "@/lib/supabase/server";
import { addDays, localDay } from "@/lib/time";
import { secondsByProject, type Session } from "@/lib/timer/session";
import { oops } from "@/lib/oops";

export const maxDuration = 60;

/**
 * Everything they have put in, as a download: ?format=json (every table that holds their words, their ledger and
 * their account: projects, tasks, events, entries with transcripts, picks, time, notes and their topics, reviews,
 * timeline words, the PC's window titles of the last 90 days, settings, profile, consents, plan, feedback) or
 * ?format=md (the ledger as a document). Recordings are files, not rows: the JSON says how to get them.
 * Read a page at a time: the database's API hands out at most 1,000 rows per request, and a long-time user has more
 * (W5: the export used to stop there without saying so).
 */
const PAGE = 1000;
type Rows = PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>;
async function all(page: (from: number, to: number) => Rows): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  for (let from = 0; ; from += PAGE) {
    const r = await page(from, from + PAGE - 1);
    if (r.error) throw new Error(r.error.message);
    rows.push(...((r.data ?? []) as Record<string, unknown>[]));
    if ((r.data ?? []).length < PAGE) return rows;
  }
}

export async function GET(request: Request) {
  const supabase = await createClient();
  const userId = await getUserId(supabase);
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const format = new URL(request.url).searchParams.get("format") === "md" ? "md" : "json";
  const today = localDay();
  // As the person (the cookie client), so the database's own rules limit every table to their rows. Each list has a
  // fixed order ending in a unique column, so pages neither overlap nor skip.
  const own = (table: string, columns: string, ...order: string[]) => all((from, to) => {
    let q = supabase.from(table).select(columns);
    for (const o of order) q = q.order(o);
    return q.range(from, to);
  });
  const ledger = () => Promise.all([
    own("projects", "id, name, aliases, description, kind, status, created_at", "created_at", "id"),
    own("items", "*", "started_at", "id"),
    own("events", "id, occurred_on, occurred_at, type, text, item_id, project_id, entry_id, source, meta, created_at", "occurred_on", "id"),
    own("entries", "id, kind, source, status, entry_day, transcript, summary, energy, extraction, audio_path, created_at, applied_at", "created_at", "id"),
    own("time_sessions", "id, started_at, ended_at, title, description, summary, project_id, item_id, focus_level, auto", "started_at", "id"),
  ]);
  let data: Awaited<ReturnType<typeof ledger>>;
  let rest: Record<string, Record<string, unknown>[]> = {};
  try {
    data = await ledger();
    if (format === "json") {
      const admin = createAdminClient();                       // two tables the browser's key can't read; by their id only
      const theirs = (table: string, columns: string, order: string) => all((from, to) => admin.from(table).select(columns).eq("user_id", userId).order(order).range(from, to));
      const [focus, notes, topics, meta, reviews, digests, activity, settings, profile, consents, account, plans, credits, feedback, reports, review] = await Promise.all([
        own("focus", "day, rank, item_id", "day", "rank"),
        own("notes", "id, title, body, archived, trashed_at, created_at, updated_at", "created_at", "id"),
        own("note_topics", "id, kind, name, summary, parent_id, archived", "id"),
        own("note_meta", "note_id, title, topic_id", "note_id"),
        own("reviews", "period, period_start, period_end, content", "period_start", "period"),
        own("timeline_digests", "*", "period", "scope"),
        own("activity", "device, app, title, screen, started_at, ended_at", "started_at", "id"),
        own("settings", "timezone, day_starts_at, morning_brief_at, debrief_nudge_at, weekly_review_dow, weekly_review_at, stale_after_days, auto_apply_high_confidence, audio_retention_days, vocabulary, corrections, about, brief", "user_id"),
        own("profiles", "display_name, photo_url, created_at", "user_id"),
        own("consents", "kind, granted, version, created_at", "created_at", "id"),
        own("accounts", "trial_ends_at, country, referral_code, created_at", "user_id"),
        own("entitlements", "source, plan, status, ends_at, renews_at, currency, amount, first_paid_at, last_paid_at, created_at", "created_at", "id"),
        own("credits", "reason, days, landed, created_at", "created_at", "id"),
        theirs("feedback", "rating, words, created_at", "created_at"),
        theirs("ai_reports", "place, shown, created_at", "created_at"),
        theirs("testimonials", "words, name, status, consented_at, decided_at, created_at", "created_at"),
      ]);
      rest = { focus, notes, note_topics: topics, note_meta: meta, reviews, timeline_digests: digests, pc_activity: activity, settings, profile, consents, account, plans, referral_days: credits, feedback, ai_reports: reports, review };
    }
  } catch (e) {
    return oops("export", e);
  }
  const [projects, items, events, entries, sessions] = data;

  const name = `saxi-${format === "md" ? "ledger" : "export"}-${today}.${format}`;
  if (format === "json") {
    const recordings = entries.filter((e) => e.audio_path).length;
    const body = JSON.stringify({
      exported_at: new Date().toISOString(),
      not_in_this_file: [
        `Recordings (${recordings} kept right now): they are audio files. Each one plays on its entry in Saxi; for the files themselves write to hello@saxi.me.`,
        "Earlier versions of notes (History, 30 days) and the calendar events read from your own calendar feed.",
      ],
      projects, items, events, entries, time_sessions: sessions, ...rest,
    }, null, 2);
    return new Response(body, { headers: { "content-type": "application/json; charset=utf-8", "content-disposition": `attachment; filename="${name}"` } });
  }

  const finished = (sessions as unknown as Session[]).filter((s) => s.ended_at);
  const tracked = new Map<string, [string, number][]>();
  const first = finished.length ? localDay(new Date(finished[0].started_at)) : today;
  for (let d = first; d <= today; d = addDays(d, 1)) {
    const t = secondsByProject(finished, [d]);
    if (t.length) tracked.set(d, t);
  }
  const md = ledgerMarkdown({
    exportedOn: today,
    projects: projects as unknown as { id: string; name: string }[],
    open: (items as unknown as { status: string; parent_id: string | null; title: string; project_id: string | null; due_date: string | null; kind: string; committed_to: string | null }[])
      .filter((i) => i.status === "open" && !i.parent_id),
    events: events as unknown as Parameters<typeof ledgerMarkdown>[0]["events"],
    entries: entries as unknown as Parameters<typeof ledgerMarkdown>[0]["entries"],
    tracked,
  });
  return new Response(md, { headers: { "content-type": "text/markdown; charset=utf-8", "content-disposition": `attachment; filename="${name}"` } });
}
