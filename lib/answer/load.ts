// Everything the answer step may look up, for one user. Runs with the service role, so every query filters by user.
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadOrder } from "@/lib/extraction/order";
import { isWon, stepOn } from "@/lib/order";
import { addDays, dayStart, localDay, toTimeInput } from "@/lib/time";
import { embeddedMeta, ownOrLibrarianTitle } from "@/lib/notes/librarian";
import { plainNoteLinks } from "@/lib/notes/markdown";
import { secondsByProject, type Session } from "@/lib/timer/session";
import type { AnswerData } from "./context";

export async function loadAnswerData(db: SupabaseClient, userId: string, now: Date): Promise<AnswerData> {
  const today = localDay(now);
  const since = addDays(today, -29);                          // 30 local days, today included
  const [projects, tasks, picks, events, entries, sessions, notes, topics, meetings, settings, order] = await Promise.all([
    db.from("projects").select("id, name").eq("user_id", userId),
    db.from("items").select("title, project_id, due_date, due_time, starred, kind, committed_to, times_pushed")
      .eq("user_id", userId).eq("status", "open").order("due_date", { nullsFirst: false }).limit(300),
    db.from("focus").select("day, rank, item:items(title)").eq("user_id", userId)
      .gte("day", today).lte("day", addDays(today, 14)).order("day").order("rank"),       // the days the CALENDAR shows
    db.from("events").select("occurred_on, type, text, project_id").eq("user_id", userId).gte("occurred_on", since)
      .order("occurred_on", { ascending: false }).order("created_at", { ascending: false }).limit(500),
    db.from("entries").select("entry_day, summary").eq("user_id", userId).eq("status", "applied")
      .gte("entry_day", since).order("entry_day", { ascending: false }),
    db.from("time_sessions").select("started_at, ended_at, project_id").eq("user_id", userId)
      .or(`ended_at.is.null,ended_at.gte.${dayStart(since).toISOString()}`),
    db.from("notes").select("title, body, archived, updated_at, note_meta(title, topic_id)").eq("user_id", userId).is("trashed_at", null)
      .order("updated_at", { ascending: false }).limit(300),
    db.from("note_topics").select("id, name, kind, summary").eq("user_id", userId).eq("archived", false).order("name"),
    db.from("calendar_events").select("title, starts_at, ends_at, all_day, location").eq("user_id", userId)
      .gte("starts_at", dayStart(today).toISOString()).lt("starts_at", dayStart(addDays(today, 15)).toISOString()).order("starts_at").limit(300),
    db.from("settings").select("brief").eq("user_id", userId).maybeSingle(),
    loadOrder(db, userId, now),
  ]);
  for (const r of [projects, tasks, picks, events, entries, sessions, notes, topics, meetings, settings]) if (r.error) throw r.error;
  const topicName = new Map((topics.data ?? []).map((t) => [t.id as string, t.name as string]));
  const filed = (notes.data ?? []).map((n) => embeddedMeta(n.note_meta) as { title: string; topic_id?: string | null } | null | undefined);

  const name = new Map((projects.data ?? []).map((p) => [p.id as string, p.name as string]));
  const project = (id: string | null) => (id ? name.get(id) ?? "" : "");
  const time: AnswerData["time"] = [];
  for (let day = since; day <= today; day = addDays(day, 1)) {
    for (const [id, seconds] of secondsByProject((sessions.data ?? []) as Session[], [day], now.getTime())) {
      time.push({ day, project: project(id) || "No project", seconds: Math.round(seconds) });
    }
  }

  // The order's step stands on its day even when nobody picked it, first as in Tasks.
  const steps = !order ? [] : [today, addDays(today, 1)].flatMap((day) => {
    const step = isWon(order.goal, day) ? null : stepOn(order.tasks, order.goal, order.picks, day);
    return step && !order.picks.some((p) => p.day === day && p.item_id === step.id) ? [{ day, title: step.words }] : [];
  });

  return {
    now,
    brief: settings.data?.brief ?? "",
    tasks: (tasks.data ?? []).map((t) => ({
      title: t.title, list: project(t.project_id), due: t.due_date ?? "", time: (t.due_time ?? "").slice(0, 5),
      starred: t.starred, kind: t.kind, committed_to: t.committed_to ?? "", times_pushed: t.times_pushed,
    })),
    picks: [...steps, ...(picks.data ?? []).map((p) => ({ day: p.day, title: (p.item as unknown as { title: string } | null)?.title ?? "" }))],
    events: (events.data ?? []).map((e) => ({ day: e.occurred_on, type: e.type, text: e.text, project: project(e.project_id) })),
    summaries: (entries.data ?? []).filter((e) => e.summary).map((e) => ({ day: e.entry_day, summary: e.summary })),
    time,
    notes: (notes.data ?? []).map((n, i) => ({
      title: ownOrLibrarianTitle(n, filed[i]),
      topic: topicName.get(filed[i]?.topic_id ?? "") ?? "",
      text: n.body,
      archived: n.archived,
      edited: localDay(new Date(n.updated_at)),
    })),
    meetings: (meetings.data ?? []).map((m) => ({
      day: localDay(new Date(m.starts_at)), start: m.all_day ? "" : toTimeInput(m.starts_at), end: m.all_day ? "" : toTimeInput(m.ends_at),
      title: m.title, all_day: m.all_day, location: m.location ?? "",
    })),
    topics: (topics.data ?? []).map((t) => ({
      name: t.name, kind: t.kind, summary: plainNoteLinks(t.summary),
      notes: filed.filter((m) => m?.topic_id === t.id).length,
    })),
  };
}
