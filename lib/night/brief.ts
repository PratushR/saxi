// Saxi's brief (Upgrades A3; workflows/note-lib.md, Night run B), for any user: what the brief is written from, and
// storing it. Shared by tools/brief-*.ts and the in-app night run.
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { BRIEF_MAX } from "@/lib/brief";
import { addDays, dayStart, localDay } from "@/lib/time";
import { secondsByProject, type Session } from "@/lib/timer/session";

/** Projects, open tasks and goals, 30 days of debrief summaries, 7 days of time, topic summaries, the PC's filing and the sessions they refiled, the current brief. */
export async function pullBrief(db: SupabaseClient, userId: string) {
  const today = localDay();
  const month = addDays(today, -29);
  const week = addDays(today, -6);
  const [settings, projects, totals, items, entries, sessions, topics, filed] = await Promise.all([
    db.from("settings").select("brief, brief_at, disconnect_days").eq("user_id", userId).maybeSingle(),
    db.from("projects").select("id, name, aliases, description, status, kind").eq("user_id", userId).order("name"),
    db.from("project_time_totals").select("project_id, seconds").eq("user_id", userId),   // a view over everyone's sessions under the server key
    db.from("items").select("title, kind, project_id, due_date, committed_to, times_pushed, starred, updated_at")
      .eq("user_id", userId).eq("status", "open").is("parent_id", null).order("updated_at", { ascending: false }).limit(300),
    db.from("entries").select("entry_day, summary").eq("user_id", userId).eq("status", "applied").gte("entry_day", month).order("entry_day"),
    db.from("time_sessions").select("started_at, ended_at, project_id").eq("user_id", userId).gte("started_at", dayStart(week).toISOString()),
    db.from("note_topics").select("name, kind, summary").eq("user_id", userId).eq("archived", false).order("name"),
    // What the PC filed in the last 30 days, and which of those they moved to another project themselves.
    db.from("time_sessions").select("title, project_id, models").eq("user_id", userId).eq("auto", true)
      .gte("started_at", dayStart(month).toISOString()).not("title", "is", null).order("started_at", { ascending: false }).limit(400),
  ]);
  for (const r of [settings, projects, totals, items, entries, sessions, topics, filed]) if (r.error) throw r.error;

  const name = new Map((projects.data ?? []).map((p) => [p.id as string, p.name as string]));
  const project = (id: string | null) => (id ? name.get(id) ?? "" : "");
  const lifetime = new Map((totals.data ?? []).map((t) => [t.project_id as string, Math.round(Number(t.seconds) / 360) / 10]));
  const rows = (sessions.data ?? []) as Session[];
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));

  return {
    today,
    current_brief: { text: (settings.data?.brief ?? "") as string, written_at: settings.data?.brief_at ?? null },
    disconnect_days: settings.data?.disconnect_days ?? [],
    projects: (projects.data ?? []).map((p) => ({ name: p.name, aliases: p.aliases ?? [], status: p.status, kind: p.kind, hours_all_time: lifetime.get(p.id) ?? 0 })),
    open_items: (items.data ?? []).map((i) => ({
      title: i.title, kind: i.kind, project: project(i.project_id), due: i.due_date ?? "", promised_to: i.committed_to ?? "",
      times_moved: i.times_pushed, starred: i.starred, touched: localDay(new Date(i.updated_at)),
    })),
    debriefs_30_days: (entries.data ?? []).filter((e) => e.summary).map((e) => ({ day: e.entry_day, summary: e.summary })),
    time_7_days: days.map((d) => ({
      day: d, by_project: secondsByProject(rows, [d]).map(([id, s]) => `${project(id) || "No project"} ${Math.round(s / 360) / 10}h`),
    })),
    week_by_project: secondsByProject(rows, days).map(([id, s]) => ({ project: project(id) || "No project", hours: Math.round(s / 360) / 10 })),
    topics: (topics.data ?? []).map((t) => ({ name: t.name, kind: t.kind, summary: t.summary })),
    pc_filed_30_days: (filed.data ?? []).map((s) => ({
      title: s.title, project: project(s.project_id) || "No project",
      ...((s.models as { fixed_by_him?: { from: string | null } } | null)?.fixed_by_him && { his_fix_from: project((s.models as { fixed_by_him: { from: string | null } }).fixed_by_him.from) || "No project" }),
    })),
  };
}
export type BriefPull = Awaited<ReturnType<typeof pullBrief>>;

export const Brief = z.string().trim().min(200, "The brief is too short to be one").max(BRIEF_MAX, `Keep the brief under ${BRIEF_MAX} characters`);

/** Stores the brief in settings.brief; the debrief, the spoken answers and the PC filer read it from the next run on. */
export async function storeBrief(db: SupabaseClient, userId: string, text: string) {
  const brief = Brief.parse(text.replace(/\r\n/g, "\n"));
  const { error } = await db.from("settings").update({ brief, brief_at: new Date().toISOString() }).eq("user_id", userId);
  if (error) throw error;
  return brief;
}
