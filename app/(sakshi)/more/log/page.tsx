import Link from "next/link";
import { SearchIcon, XIcon } from "lucide-react";
import { heatmap } from "@/lib/dashboard";
import { createClient, getUserId } from "@/lib/supabase/server";
import { addDays, dayLabel, dayStart, localDay, monthName, shortDay, weekStart } from "@/lib/time";
import { SESSION_COLUMNS, secondsByProject, type Session } from "@/lib/timer/session";
import { cn } from "@/lib/utils";
import { byDay, DayList, type DayEntry, type LedgerEvent } from "@/app/(sakshi)/timeline/day-list";

const RANGES = [7, 30, 90] as const;
// The filters, as ledger event types. A filter shows only those lines, without summaries or tracked time.
const TYPES = { done: ["done", "win"], moved: ["pushed"], decided: ["decision"], ideas: ["idea"], notes: ["note"], meetings: ["meeting"] } as const;
type Type = keyof typeof TYPES;
const TYPE_LABEL: Record<Type, string> = { done: "Done", moved: "Moved", decided: "Decided", ideas: "Ideas", notes: "Notes", meetings: "Meetings" };
const WEEKS = 12;
const EVENT_COLUMNS = "id, occurred_on, type, text, source, meta, project_id";

/** LIKE pattern for words typed into search: % and _ are taken literally. */
const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * The log (More → Log; the Timeline before CP-45): a 12-week heatmap (tap a day), search across the ledger and the debriefs,
 * the last 7, 30 or 90 days, and one kind of line at a time. Every day lists its tracked time, its debrief summary
 * (tap for the transcript and audio) and its ledger lines. All of it works through the address, so Back steps back.
 */
export default async function LogPage({ searchParams }: PageProps<"/more/log">) {
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const range = RANGES.find((r) => String(r) === one(sp.range)) ?? 30;
  const type = (one(sp.type) in TYPES ? one(sp.type) : "") as Type | "";
  const day = /^\d{4}-\d{2}-\d{2}$/.test(one(sp.day)) ? one(sp.day) : "";
  const q = one(sp.q).trim().slice(0, 100);

  const supabase = await createClient();
  await getUserId(supabase);                                 // dates below are in the user's zone
  const today = localDay();
  const first = addDays(weekStart(today), -7 * (WEEKS - 1));
  const [from, to] = q ? ["0001-01-01", today] : day ? [day, day] : [addDays(today, -(range - 1)), today];

  let ledger = supabase.from("events").select(EVENT_COLUMNS);
  if (type) ledger = ledger.in("type", [...TYPES[type]]);
  ledger = q ? ledger.ilike("text", like(q)) : ledger.gte("occurred_on", from).lte("occurred_on", to);
  const [heat, heatEntries, events, entriesBySummary, entriesByTranscript, projects, sessions] = await Promise.all([
    supabase.from("events").select("occurred_on").gte("occurred_on", first).limit(10000),
    supabase.from("entries").select("entry_day").in("status", ["applied", "answered"]).gte("entry_day", first),
    ledger.order("occurred_on", { ascending: false }).order("created_at").limit(q ? 300 : 2000),
    type ? { data: [] } : q
      ? supabase.from("entries").select("id, entry_day, summary").eq("status", "applied").ilike("summary", like(q)).limit(100)
      : supabase.from("entries").select("id, entry_day, summary").eq("status", "applied").gte("entry_day", from).lte("entry_day", to).order("created_at"),
    q && !type
      ? supabase.from("entries").select("id, entry_day, summary").eq("status", "applied").ilike("transcript", like(q)).limit(100)
      : { data: [] },
    supabase.from("projects").select("id, name"),
    type || q ? { data: [] } : supabase.from("time_sessions").select(SESSION_COLUMNS).not("ended_at", "is", null)
      .gte("started_at", dayStart(addDays(from, -1)).toISOString()).lt("started_at", dayStart(addDays(to, 1)).toISOString()),
  ]);
  const projectName = new Map((projects.data ?? []).map((p) => [p.id as string, p.name as string]));

  const counts = new Map<string, number>();
  for (const r of [...(heat.data ?? []).map((e) => e.occurred_on), ...(heatEntries.data ?? []).map((e) => e.entry_day)]) {
    counts.set(r, (counts.get(r) ?? 0) + 1);
  }
  const grid = heatmap(counts, today, WEEKS);
  const entries = [...new Map([...(entriesBySummary.data ?? []), ...(entriesByTranscript.data ?? [])].map((e) => [e.id, e])).values()] as DayEntry[];
  const tracked = new Map<string, [string, number][]>();
  if (!type && !q) for (let d = from; d <= to; d = addDays(d, 1)) tracked.set(d, secondsByProject((sessions.data ?? []) as Session[], [d]));
  const days = byDay((events.data ?? []) as LedgerEvent[], entries, tracked);
  const done = (events.data ?? []).filter((e) => e.type === "done").length;

  const href = (p: Record<string, string | number | undefined>) => {
    const s = new URLSearchParams();
    const all: Record<string, string | number | undefined> = { range: range === 30 ? undefined : range, type: type || undefined, ...p };
    for (const [k, v] of Object.entries(all)) {
      if (v !== undefined && v !== "") s.set(k, String(v));
    }
    return `/more/log${s.size ? `?${s}` : ""}`;
  };
  const chip = (on: boolean) => cn("shrink-0 rounded-full px-3 py-1.5 text-sm", on ? "bg-primary font-medium text-primary-foreground" : "bg-muted text-muted-foreground");

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 pt-3 pb-8">
      <h1 className="text-2xl font-semibold tracking-tight">Log</h1>

      {/* 12 columns of weeks, Monday on top; small enough to leave the days themselves in view. */}
      <div className="mt-3 flex gap-1.5" aria-label={`The last ${WEEKS} weeks`}>
        <div aria-hidden className="grid grid-rows-[1rem_repeat(7,18px)] gap-[3px] text-[10px] leading-none text-muted-foreground">
          {["", "M", "", "W", "", "F", "", ""].map((l, i) => <span key={i} className="flex items-center">{l}</span>)}
        </div>
        <div className="grid auto-cols-[18px] grid-flow-col gap-[3px]">
          {grid.map((week, w) => (
            <div key={week[0].day} className="grid grid-rows-[1rem_repeat(7,18px)] gap-[3px]">
              <span aria-hidden className="text-[10px] leading-4 whitespace-nowrap text-muted-foreground">
                {(w === 0 || monthName(week[0].day) !== monthName(grid[w - 1][0].day)) ? monthName(week[0].day) : ""}
              </span>
              {week.map((c) => c.future ? <span key={c.day} /> : (
                <Link key={c.day} href={href({ day: c.day, range: undefined, type: undefined })}
                  aria-label={`${shortDay(c.day)}: ${c.count === 0 ? "nothing logged" : `${c.count} on the ledger`}`}
                  className={cn("rounded-[3px]", ["bg-muted", "bg-primary/25", "bg-primary/45", "bg-primary/70", "bg-primary"][c.level],
                    c.day === today && "ring-1 ring-foreground/60", c.day === day && "ring-2 ring-foreground")} />
              ))}
            </div>
          ))}
        </div>
      </div>

      <form action="/more/log" role="search" className="mt-4 flex h-11 items-center gap-2 rounded-xl bg-muted px-3">
        <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
        <input type="search" name="q" defaultValue={q} placeholder="Search what you did, said or decided" aria-label="Search the timeline"
          className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground" />
        {type && <input type="hidden" name="type" value={type} />}
      </form>

      <nav aria-label="Filters" className="-mx-4 mt-3 flex gap-1.5 overflow-x-auto px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {!q && !day && RANGES.map((r) => (
          <Link key={r} href={href({ range: r === 30 ? undefined : r })} aria-current={r === range ? "true" : undefined} className={chip(r === range)}>{r} days</Link>
        ))}
        {!q && !day && <span aria-hidden className="mx-1 w-px shrink-0 self-stretch bg-border" />}
        {(Object.keys(TYPES) as Type[]).map((k) => (
          <Link key={k} href={href({ type: k === type ? undefined : k, ...(q && { q }), ...(day && { day }) })} aria-current={k === type ? "true" : undefined} className={chip(k === type)}>
            {TYPE_LABEL[k]}
          </Link>
        ))}
      </nav>

      {(q || day) && (
        <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
          <span className="flex-1">
            {q ? `${(events.data ?? []).length + entries.length || "Nothing"} found for “${q}”` : `${dayLabel(day, today)}${dayLabel(day, today).length < 10 ? ` · ${day}` : ""}`}
          </span>
          <Link href={href({})} aria-label={q ? "Clear the search" : "Back to the last days"} className="grid size-8 place-items-center rounded-full hover:bg-muted">
            <XIcon className="size-4" />
          </Link>
        </p>
      )}
      {!q && !day && done > 0 && <p className="mt-4 text-sm text-muted-foreground">{done} done in the last {range} days.</p>}

      {days.length === 0 && !q && (
        <p className="py-8 text-center text-muted-foreground">
          {day || type ? "Nothing here for this one." : "Nothing here yet. Tap the mic and talk for a minute."}
        </p>
      )}
      <DayList days={days} today={today} projectName={projectName} />
    </main>
  );
}
