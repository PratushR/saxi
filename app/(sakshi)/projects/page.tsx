import Link from "next/link";
import { BACK_DAYS, lastTouched, since } from "@/lib/dashboard";
import { createClient, getUserId } from "@/lib/supabase/server";
import { addDays, dayLabel, dayStart, formatDuration, localDay, weekStart } from "@/lib/time";
import { secondsByProject, type Session } from "@/lib/timer/session";
import { AgingBar, touchedLabel } from "./aging";

/**
 * Projects (BUILD_PLAN: "What's going stale?"): each active project with when it was last touched (work on its
 * timeline, or time tracked on it) and an aging bar, its open tasks, the next due date, how often they've moved,
 * and this week's time; most recently touched first. Parked ideas at the bottom.
 */
export default async function ProjectsPage() {
  const supabase = await createClient();
  await getUserId(supabase);                                 // dates below are in the user's zone
  const today = localDay();
  const back = addDays(today, -BACK_DAYS);
  const [projects, events, sessions, open, ideas, settings] = await Promise.all([
    supabase.from("projects").select("id, name").eq("status", "active"),
    // These two newest first: the API hands out 1,000 rows at most, whatever the limit, and the newest are the ones that count.
    supabase.from("events").select("occurred_on, type, project_id").not("project_id", "is", null).gte("occurred_on", back)
      .order("occurred_on", { ascending: false }).limit(10000),
    supabase.from("time_sessions").select("started_at, ended_at, project_id").gte("started_at", dayStart(back).toISOString())
      .order("started_at", { ascending: false }).limit(10000),
    supabase.from("items").select("project_id, due_date, times_pushed, parent_id").eq("status", "open").not("project_id", "is", null),
    supabase.from("events").select("id, occurred_on, text, project_id").eq("type", "idea").order("occurred_on", { ascending: false }).limit(50),
    supabase.from("settings").select("stale_after_days").maybeSingle(),
  ]);
  const staleAfter = settings.data?.stale_after_days ?? 7;
  const touched = lastTouched(events.data ?? [], (sessions.data ?? []) as Session[]);
  const week = Array.from({ length: 7 }, (_, i) => addDays(weekStart(today), i)).filter((d) => d <= today);
  const thisWeek = new Map(secondsByProject((sessions.data ?? []) as Session[], week));
  const name = new Map((projects.data ?? []).map((p) => [p.id, p.name]));

  const cards = (projects.data ?? []).map((p) => {
    const mine = (open.data ?? []).filter((t) => t.project_id === p.id && !t.parent_id);
    const next = mine.map((t) => t.due_date).filter((d): d is string => !!d && d >= today).sort()[0];
    return {
      ...p, days: since(touched.get(p.id), today), open: mine.length, next,
      pushes: mine.reduce((s, t) => s + t.times_pushed, 0), seconds: thisWeek.get(p.id) ?? 0,
    };
  }).sort((a, b) => (a.days ?? 1e9) - (b.days ?? 1e9) || a.name.localeCompare(b.name));

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 pt-3 pb-8">
      <h1 className="text-2xl font-semibold tracking-tight">What&apos;s going stale</h1>
      {cards.length === 0 && <p className="py-8 text-center text-muted-foreground">No projects yet. Name one in a debrief and it shows up here.</p>}
      <ul className="mt-3 flex flex-col gap-2">
        {cards.map((p) => {
          const meta = [
            p.open ? `${p.open} open` : null,
            p.next ? `next ${p.next === today ? "today" : dayLabel(p.next, today)}` : null,
            p.seconds >= 60 ? `${formatDuration(p.seconds)} this week` : null,
            p.pushes ? `moved ${p.pushes} ${p.pushes === 1 ? "time" : "times"}` : null,
          ].filter(Boolean).join(" · ");
          return (
            <li key={p.id}>
              <Link href={`/projects/${p.id}`} className="flex flex-col gap-2 rounded-2xl border px-4 py-3 hover:bg-muted/50">
                <span className="flex items-baseline gap-3">
                  <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
                  <span className="shrink-0 text-sm text-muted-foreground">{touchedLabel(p.days)}</span>
                </span>
                <AgingBar days={p.days} staleAfter={staleAfter} />
                {meta && <span className="text-sm text-muted-foreground">{meta}</span>}
              </Link>
            </li>
          );
        })}
      </ul>

      {(ideas.data ?? []).length > 0 && (
        <section className="pt-7">
          <h2 className="pb-1 text-[15px] font-semibold">Parked ideas</h2>
          <ul className="flex flex-col gap-2">
            {(ideas.data ?? []).map((i) => (
              <li key={i.id} className="text-sm leading-snug">
                {i.text}
                <span className="text-muted-foreground"> · {[i.project_id ? name.get(i.project_id) : null, dayLabel(i.occurred_on, today)].filter(Boolean).join(" · ")}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
