import Link from "next/link";
import { CalendarPlusIcon, ChevronRightIcon, CloudOffIcon } from "lucide-react";
import { isDown, listIntegrations } from "@/lib/integrations";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getUserId } from "@/lib/supabase/server";
import { clock } from "@/lib/tasks";
import { addDays, dayStart, daysBetween, localDay, shortDay, timeOfDay } from "@/lib/time";
import { cn } from "@/lib/utils";

type Row = { key: string; time: string; title: string; meta: string; href?: string; promise?: boolean };

const RANGES = [14, 30] as const;

/**
 * Upcoming (BUILD_PLAN: "What's coming?"): from tomorrow, 14 days (30 on a tap), day by day: meetings from the
 * calendar, then promises and tasks due that day. Goals with their progress at the end. Read-only: a task opens in Tasks.
 */
export default async function UpcomingPage({ searchParams }: PageProps<"/upcoming">) {
  const days = (await searchParams).days === "30" ? 30 : 14;
  const supabase = await createClient();
  const userId = await getUserId(supabase);
  const today = localDay();
  const [from, to] = [addDays(today, 1), addDays(today, days)];
  const [meetings, due, goals, projects, feeds] = await Promise.all([
    supabase.from("calendar_events").select("id, title, starts_at, all_day, location")
      .gte("starts_at", dayStart(from).toISOString()).lt("starts_at", dayStart(addDays(to, 1)).toISOString()).order("starts_at"),
    supabase.from("items").select("id, title, kind, committed_to, due_date, due_time, project_id, parent_id")
      .eq("status", "open").gte("due_date", from).lte("due_date", to).order("due_date").order("due_time", { nullsFirst: false }),
    supabase.from("items").select("id, title, project_id").eq("status", "open").eq("kind", "goal"),
    supabase.from("projects").select("id, name"),
    userId ? listIntegrations(createAdminClient(), userId) : Promise.resolve([]),
  ]);
  const name = new Map((projects.data ?? []).map((p) => [p.id, p.name]));
  const calendar = feeds.find((f) => f.provider === "calendar");

  const byDay = new Map<string, Row[]>();
  const add = (day: string, row: Row) => byDay.set(day, [...(byDay.get(day) ?? []), row]);
  for (const m of meetings.data ?? []) {
    add(localDay(new Date(m.starts_at)), {
      key: `m${m.id}`, time: m.all_day ? "All day" : timeOfDay(m.starts_at), title: m.title || "(No title)", meta: m.location ?? "",
    });
  }
  for (const t of (due.data ?? []).filter((x) => !x.parent_id)) {
    const promise = t.kind === "commitment";
    add(t.due_date!, {
      key: `t${t.id}`, time: t.due_time ? clock(t.due_time) : "", title: t.title, promise, href: `/time/tasks?open=${t.id}`,
      meta: [promise ? (t.committed_to ? `promise to ${t.committed_to}` : "promise") : null, t.project_id ? name.get(t.project_id) : null].filter(Boolean).join(" · "),
    });
  }
  const ordered = [...byDay].sort(([a], [b]) => a.localeCompare(b));
  const goalIds = (goals.data ?? []).map((g) => g.id);
  const steps = goalIds.length ? (await supabase.from("items").select("parent_id, status").in("parent_id", goalIds)).data ?? [] : [];
  const progress = (goals.data ?? []).map((g) => {
    const kids = steps.filter((c) => c.parent_id === g.id && c.status !== "dropped");
    return { id: g.id, title: g.title, project: g.project_id ? name.get(g.project_id) : null, done: kids.filter((c) => c.status === "done").length, total: kids.length };
  });

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 pt-3 pb-8">
      <header className="flex items-center gap-2">
        <h1 className="flex-1 text-2xl font-semibold tracking-tight">Upcoming</h1>
        <nav aria-label="How far ahead" className="flex gap-1 rounded-lg bg-muted p-1 text-sm">
          {RANGES.map((n) => (
            <Link key={n} href={n === 14 ? "/upcoming" : `/upcoming?days=${n}`} aria-current={n === days ? "page" : undefined}
              className={cn("rounded-md px-2.5 py-1", n === days ? "bg-background font-medium shadow-sm" : "text-muted-foreground")}>
              {n} days
            </Link>
          ))}
        </nav>
      </header>

      {calendar && isDown(calendar) && (
        <Link href="/settings" className="mt-2 flex items-center gap-2.5 py-2 text-sm [&>svg]:size-[18px]">
          <CloudOffIcon className="shrink-0 text-muted-foreground" />
          <span className="flex-1">Your calendar hasn&apos;t synced{calendar.last_synced_at ? ` since ${timeOfDay(calendar.last_synced_at)}` : ""}; meetings may be out of date.</span>
          <ChevronRightIcon className="text-muted-foreground" />
        </Link>
      )}

      {ordered.length === 0 && <p className="py-8 text-center text-muted-foreground">Nothing in the next {days} days.</p>}

      {ordered.map(([day, rows]) => (
        <section key={day} className="pt-5">
          <h2 className="pb-1 text-sm font-medium text-muted-foreground">
            {daysBetween(today, day) === 1 ? `Tomorrow · ${shortDay(day)}` : shortDay(day)}
          </h2>
          {rows.map((r) => {
            const body = (
              <>
                <span className="w-[4.5rem] shrink-0 pt-px text-sm text-muted-foreground tabular-nums">{r.time}</span>
                <span className="min-w-0 flex-1">
                  <span className="block break-words leading-snug">{r.title}</span>
                  {r.meta && <span className={cn("mt-0.5 block text-sm", r.promise ? "text-brand" : "text-muted-foreground")}>{r.meta}</span>}
                </span>
              </>
            );
            return r.href
              ? <Link key={r.key} href={r.href} className="flex items-start gap-3 rounded-lg py-1.5 hover:bg-muted/60">{body}</Link>
              : <div key={r.key} className="flex items-start gap-3 py-1.5">{body}</div>;
          })}
        </section>
      ))}

      {progress.length > 0 && (
        <section className="pt-6">
          <h2 className="pb-1 text-[15px] font-semibold">Goals</h2>
          {progress.map((g) => (
            <Link key={g.id} href={`/time/tasks?open=${g.id}`} className="flex flex-col gap-1.5 rounded-lg py-2 hover:bg-muted/60">
              <span className="flex items-baseline gap-2">
                <span className="min-w-0 flex-1 break-words">{g.title}</span>
                <span className="shrink-0 text-sm text-muted-foreground tabular-nums">{g.total ? `${g.done} of ${g.total}` : "no steps yet"}</span>
              </span>
              {g.total > 0 && (
                <span className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <span className="block h-full rounded-full bg-primary" style={{ width: `${(g.done / g.total) * 100}%` }} />
                </span>
              )}
            </Link>
          ))}
        </section>
      )}

      {!calendar && (
        <Link href="/settings#calendar" className="mt-6 flex items-center gap-2.5 border-t py-3 text-sm text-muted-foreground hover:text-foreground [&>svg]:size-[18px]">
          <CalendarPlusIcon className="shrink-0" />
          <span className="flex-1">Connect your calendar to see meetings here</span>
          <ChevronRightIcon />
        </Link>
      )}
    </main>
  );
}
