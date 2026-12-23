import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeftIcon } from "lucide-react";
import { BACK_DAYS, lastTouched, since } from "@/lib/dashboard";
import { createClient, getUserId } from "@/lib/supabase/server";
import { dueLabel } from "@/lib/tasks";
import { addDays, dayLabel, dayStart, formatDuration, localDay, weekStart } from "@/lib/time";
import { secondsByProject, secondsPerDay, type Session } from "@/lib/timer/session";
import { byDay, DayList, type LedgerEvent } from "../../timeline/day-list";
import { AgingBar, touchedLabel } from "../aging";

const DAYS = 90;                                               // of its timeline; "last touched" looks as far back as the list of projects
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** One project: when it was last touched, its time, its open tasks, its decisions with their why, and 90 days of its timeline. */
export default async function ProjectPage({ params }: PageProps<"/projects/[id]">) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const supabase = await createClient();
  await getUserId(supabase);                                 // dates below are in the user's zone
  const today = localDay();
  const back = addDays(today, -(DAYS - 1));
  const from = addDays(today, -BACK_DAYS);
  const [project, open, events, decisions, sessions, total, settings] = await Promise.all([
    supabase.from("projects").select("id, name, aliases, status").eq("id", id).maybeSingle(),
    supabase.from("items").select("id, title, kind, committed_to, due_date, due_time, times_pushed").eq("project_id", id).eq("status", "open")
      .is("parent_id", null).order("due_date", { nullsFirst: false }).order("position"),
    supabase.from("events").select("id, occurred_on, type, text, source, meta, project_id").eq("project_id", id).gte("occurred_on", from)
      .order("occurred_on", { ascending: false }).order("created_at").limit(1000),
    supabase.from("events").select("id, occurred_on, text, meta").eq("project_id", id).eq("type", "decision").order("occurred_on", { ascending: false }).limit(50),
    supabase.from("time_sessions").select("started_at, ended_at, project_id").eq("project_id", id).not("ended_at", "is", null)
      .gte("started_at", dayStart(from).toISOString()).order("started_at", { ascending: false }),
    supabase.from("project_time_totals").select("seconds").eq("project_id", id).maybeSingle(),
    supabase.from("settings").select("stale_after_days").maybeSingle(),
  ]);
  if (!project.data) notFound();

  const s = (sessions.data ?? []) as Session[];
  const lines = ((events.data ?? []) as LedgerEvent[]).filter((e) => e.occurred_on >= back);
  const days = since(lastTouched(events.data ?? [], s).get(id), today);
  const week = Array.from({ length: 7 }, (_, i) => addDays(weekStart(today), i)).filter((d) => d <= today);
  const thisWeek = secondsPerDay(s, week).reduce((a, b) => a + b, 0);
  const tracked = new Map<string, [string, number][]>();
  for (let d = back; d <= today; d = addDays(d, 1)) tracked.set(d, secondsByProject(s, [d]));
  const allTime = Number(total.data?.seconds ?? 0);
  const line = [
    days === null ? "Not touched yet" : `Touched ${touchedLabel(days)}`,
    thisWeek >= 60 ? `${formatDuration(thisWeek)} this week` : null,
    allTime >= 60 ? `${formatDuration(allTime)} in all` : null,
  ].filter(Boolean).join(" · ");

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 pt-3 pb-8">
      <Link href="/projects" className="-ml-1.5 flex w-fit items-center gap-0.5 rounded-lg py-1 pr-2 text-sm text-muted-foreground hover:text-foreground">
        <ChevronLeftIcon className="size-4" />Projects
      </Link>
      <h1 className="mt-1 text-2xl font-semibold tracking-tight break-words">{project.data.name}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{line}</p>
      <div className="mt-2"><AgingBar days={days} staleAfter={settings.data?.stale_after_days ?? 7} /></div>

      {(open.data ?? []).length > 0 && (
        <section className="pt-6">
          <h2 className="pb-1 text-[15px] font-semibold">Open</h2>
          {(open.data ?? []).map((t) => {
            const meta = [
              t.due_date ? dueLabel(t, today)?.text : null,
              t.kind === "commitment" ? (t.committed_to ? `promise to ${t.committed_to}` : "promise") : null,
              t.times_pushed ? `moved ${t.times_pushed} ${t.times_pushed === 1 ? "time" : "times"}` : null,
            ].filter(Boolean).join(" · ");
            return (
              <Link key={t.id} href={`/time/tasks?open=${t.id}`} className="flex flex-col rounded-lg py-2 hover:bg-muted/60">
                <span className="break-words leading-snug">{t.title}</span>
                {meta && <span className="mt-0.5 text-sm text-muted-foreground">{meta}</span>}
              </Link>
            );
          })}
        </section>
      )}

      {(decisions.data ?? []).length > 0 && (
        <section className="pt-6">
          <h2 className="pb-1 text-[15px] font-semibold">Decisions</h2>
          <ul className="flex flex-col gap-2.5">
            {(decisions.data ?? []).map((d) => (
              <li key={d.id} className="text-sm leading-snug">
                <span className="text-[15px]">{d.text}</span>
                {[str(d.meta?.why) && `Because ${str(d.meta?.why)}`, str(d.meta?.reopen_if) && `Reopen if ${str(d.meta?.reopen_if)}`, dayLabel(d.occurred_on, today)]
                  .filter(Boolean).map((x) => <span key={x as string} className="block text-muted-foreground">{x}</span>)}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="pt-4">
        <h2 className="pt-2 text-[15px] font-semibold">Last {DAYS} days</h2>
        {lines.length === 0 && [...tracked.values()].every((t) => !t.length)
          ? <p className="py-2 text-sm text-muted-foreground">Nothing on this project&apos;s timeline.</p>
          : <DayList days={byDay(lines, [], tracked)} today={today} projectName={new Map()} showProject={false} />}
      </section>
    </main>
  );
}
