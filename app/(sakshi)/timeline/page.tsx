import type { CSSProperties, ReactNode } from "react";
import Link from "next/link";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { essence, monthGrid, opNameOnly, sync, type Sync } from "@/lib/dashboard";
import { firstName } from "@/lib/person";
import { createClient, getUserId } from "@/lib/supabase/server";
import { addDays, dayOfWeek, dayStart, formatDuration, isoWeek, localDay, longMonth, monthName, shortDay, timeOfDay, weekStart, weekday } from "@/lib/time";
import { anchor, LEVELS, levelDown, levelUp, monthEnd, period, periodKey, timelineHref, yearStart, type Level, type Scope } from "@/lib/timeline";
import { dayStrip, projectSlots, RUNNING_COLUMNS, secondsByProject, sessionSeconds, slotColor, type Session } from "@/lib/timer/session";
import { cn } from "@/lib/utils";
import type { LedgerEvent } from "./day-list";
import { FirstVisitGuide } from "@/components/guides";
import { Zoom } from "./zoom";
import { hud } from "../hud";
import "../animus.css";

type Entry = { id: string; entry_day: string; summary: string | null; created_at: string };
type Digest = { scope: Scope; period: string; title: string; line: string; story: string; memories: { day: string; text: string }[] };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TOP = ["win", "done", "decision"];                           // what a day's line shows first
const DETAIL = ["win", "done", "decision", "idea", "note", "pushed", "created", "meeting"];
const MARK: Record<string, string> = { win: "★", decision: "◆", done: "✓" };

const hours = (s: number) => (s < 3600 ? `${Math.round(s / 60)}m` : `${(s / 3600).toFixed(1)}h`);
const total = (p: [string, number][]) => p.reduce((s, [, n]) => s + n, 0);
const short = (d: string) => `${weekday(d).slice(0, 3)} ${Number(d.slice(8))}`;
const vars = (v: Record<string, string | number>) => v as CSSProperties;
const span = (from: string, last: string) => (from.slice(0, 7) === last.slice(0, 7)
  ? `${Number(from.slice(8))}–${Number(last.slice(8))} ${monthName(from)}` : `${Number(from.slice(8))} ${monthName(from)} – ${Number(last.slice(8))} ${monthName(last)}`);

/**
 * Timeline v3 (his board feedback, 31 Oct): five levels, Day · Week · Month · Year · Life, from the triangle's menu, by a tap on a node
 * or a card (down a level), or by pinching (Ctrl + scroll on the laptop; zoom.tsx). A week is a DNA strand of days; a
 * month, a year and a life are a helix of waypoints (the board's "Sequence map"), each a card with a title and a line
 * Claude wrote in the night run (timeline_digests, Night run D); a month and a year open with their story and key
 * memories. Without a digest yet, a period shows what can be worked out (a debrief's essence, its projects, its best
 * outcome). Sequence numbers, hours and sync stay on the week and the day only (his ask). Motion is CSS, in animus.css.
 */
export default async function TimelinePage({ searchParams }: PageProps<"/timeline">) {
  const sp = await searchParams;
  await getUserId();                                          // dates below are in the user's zone
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const today = localDay();
  const pick = (v: string) => (DAY.test(v) && v <= today ? v : "");
  const day = pick(one(sp.day));
  const at = day || pick(one(sp.at)) || today;
  const asked = one(sp.view) as Level;
  const view: Level = day ? "day" : LEVELS.includes(asked) && asked !== "day" ? asked : "week";

  const supabase = await createClient();
  const [settings, first, profile] = await Promise.all([
    supabase.from("settings").select("disconnect_days").maybeSingle(),
    supabase.from("entries").select("entry_day").not("entry_day", "is", null).order("entry_day").limit(1).maybeSingle(),
    supabase.from("profiles").select("display_name").maybeSingle(),
  ]);
  const me = firstName(profile.data?.display_name);          // a debrief's summary starts with it; a day's line doesn't
  const since = (first.data?.entry_day as string | undefined) ?? today;      // sync, and the record, start at his first capture
  const off = ((settings.data?.disconnect_days ?? []) as number[]).map(Number);
  const { from, last } = period(view, at, since, today);
  const to = last > today ? today : last;
  const start = dayStart(from).toISOString();
  const end = dayStart(addDays(to, 1)).toISOString();

  // ponytail: a year or a life reads every session in it; aggregate per day in the database once there are years of them.
  const [projects, totals, sessions, entries, events, digests] = await Promise.all([
    supabase.from("projects").select("id, name, status"),
    supabase.from("project_time_totals").select("project_id, seconds"),
    supabase.from("time_sessions").select(RUNNING_COLUMNS).lt("started_at", end).or(`ended_at.gt.${start},ended_at.is.null`).order("started_at").limit(20000),
    supabase.from("entries").select("id, entry_day, summary, created_at").in("status", ["applied", "answered"]).gte("entry_day", from).lte("entry_day", to).order("created_at"),
    supabase.from("events").select("id, occurred_on, type, text, source, meta, project_id").in("type", view === "day" || view === "week" ? DETAIL : TOP)
      .gte("occurred_on", from).lte("occurred_on", to).order("created_at").limit(5000),
    supabase.from("timeline_digests").select("scope, period, title, line, story, memories").gte("period", yearStart(addDays(from, -6))).lte("period", to),
  ]);
  const lifetime = new Map((totals.data ?? []).map((t) => [t.project_id as string, Number(t.seconds)]));
  const slots = projectSlots((projects.data ?? []).map((p) => ({ ...p, seconds: lifetime.get(p.id) ?? 0 })));
  const name = new Map((projects.data ?? []).map((p) => [p.id as string, p.name as string]));
  const color = (id: string) => (id ? slotColor(slots.get(id) ?? 0) : "var(--muted-foreground)");
  const label = (id: string) => (id ? name.get(id) ?? "Project" : "No project");
  const rows = (sessions.data ?? []) as unknown as Session[];
  const ledger = ((events.data ?? []) as LedgerEvent[]).filter((e) => !opNameOnly(e.text));
  const debriefs = (entries.data ?? []) as Entry[];
  const debriefed = new Set(debriefs.map((e) => e.entry_day));
  const digest = new Map(((digests.data ?? []) as Digest[]).map((d) => [`${d.scope}:${d.period}`, d]));
  const dg = (scope: Scope, d: string) => digest.get(`${scope}:${periodKey(scope, d)}`);

  const days: string[] = [];
  for (let d = from; d <= last; d = addDays(d, 1)) days.push(d);
  const past = days.filter((d) => d <= today);
  const perDay = new Map(past.map((d) => [d, secondsByProject(rows, [d])]));
  const isOff = (d: string) => off.includes(dayOfWeek(d)) && !debriefed.has(d);
  const best = (ds: string[]) => ledger.filter((e) => ds.includes(e.occurred_on) && TOP.includes(e.type)).sort((a, b) => TOP.indexOf(a.type) - TOP.indexOf(b.type))[0];
  // A day, a week, a month or a year as a node: size = hours, colour = its main project, a halo when the day was debriefed.
  const node = (ds: string[], dayHalo = false): Node => {
    const mine = secondsByProject(rows, ds.filter((d) => d <= today));
    const d0 = ds[0];
    return {
      secs: total(mine), fill: mine[0] ? color(mine[0][0]) : "var(--brand)", halo: dayHalo && debriefed.has(d0),
      state: d0 > today ? "future" : ds.includes(today) ? "today" : ds.length === 1 && isOff(d0) ? "off" : "past",
    };
  };

  // Moving about: the level menu carries the day this period hands on; ‹ › step a period; pinch goes a level up or down.
  const a = anchor(from, last, today);
  const href = (level: Level, d: string) => timelineHref(level, d, today);
  const step = view === "day" ? 1 : view === "week" ? 7 : 0;
  const prevDay = view === "life" || from <= since ? null : step ? addDays(from, -step) : addDays(from, -1);
  const nextDay = view === "life" ? null : step ? addDays(from, step) : addDays(last, 1);
  const nav = {
    prev: prevDay && href(view, prevDay),
    next: nextDay && nextDay <= today ? href(view, nextDay) : null,
    tabs: LEVELS.map((l) => ({ level: l, href: href(l, a) })),
  };
  const out = levelUp(view) && href(levelUp(view)!, a);
  const into = levelDown(view) && href(levelDown(view)!, a);

  // The day's own words when there's no digest: a debrief's essence, else its longest session's name.
  const longest = (d: string) => rows.filter((s) => localDay(new Date(s.started_at)) === d)
    .sort((x, y) => sessionSeconds(y) - sessionSeconds(x)).map((s) => s.title || s.item?.title).find(Boolean) ?? "";
  const own = (d: string) => essence(debriefs.filter((e) => e.entry_day === d).at(-1)?.summary, me) || longest(d);
  const projectsOf = (ds: string[]) => secondsByProject(rows, ds.filter((d) => d <= today)).slice(0, 2).map(([id]) => label(id)).join(" · ");

  let body: ReactNode;
  if (view === "day") {
    body = (
      <>
        <Head eyebrow={`Sequence ${isoWeek(day)}`} title={shortDay(day)} view={view} nav={nav} />
        <Day day={day} today={today} rows={rows} off={isOff(day)} debriefs={debriefs.filter((e) => e.entry_day === day)}
          ledger={ledger.filter((e) => e.occurred_on === day)} byProject={perDay.get(day) ?? []} digest={dg("day", day)} line={own(day)}
          color={color} label={label} />
      </>
    );
  } else if (view === "week") {
    const s = sync(days, debriefed, today, off, since);
    body = (
      <>
        <Head eyebrow={`Sequence ${isoWeek(from)}`} title={span(from, last)} view={view} nav={nav} sync={s} />
        <Story d={dg("week", from)} />
        <Where byProject={secondsByProject(rows, past)} color={color} label={label} />
        <Week days={days} today={today} node={(d) => node([d], true)} secs={(d) => total(perDay.get(d) ?? [])}
          digest={(d) => dg("day", d)} own={own} isOff={isOff} best={(d) => best([d])} href={(d) => href("day", d)} />
      </>
    );
  } else {
    // Month: its weeks. Year: its months. Life: its years. Newest first; what came before his first capture is one line.
    const groups: { key: string; days: string[]; hex: string; label: string; scope: Scope; beads: string[][] }[] = [];
    let before: string | null = null;
    if (view === "month") {
      for (const week of monthGrid(from)) {
        const ds = week.filter((d): d is string => !!d);
        if (ds[0] > today || ds.at(-1)! < since) continue;
        groups.push({ key: ds[0], days: ds, hex: String(isoWeek(ds[0])), label: span(ds[0], ds.at(-1)!), scope: "week", beads: ds.map((d) => [d]) });
      }
      if (since > from && since <= last) before = `${span(from, addDays(since, -1))}: before Saxi`;
    } else if (view === "year") {
      for (let m = from; m <= to; m = addDays(monthEnd(m), 1)) {
        const ds = days.filter((d) => d.slice(0, 7) === m.slice(0, 7));
        if (ds.at(-1)! < since) continue;
        const weeks = [...new Set(ds.map(weekStart))].map((w) => ds.filter((d) => weekStart(d) === w));
        groups.push({ key: m, days: ds, hex: monthName(m).toUpperCase(), label: `${longMonth(m)} ${m.slice(0, 4)}`, scope: "month", beads: weeks });
      }
      if (since > from && since <= last && since.slice(5, 7) !== "01") before = `${monthName(from)} – ${monthName(addDays(since.slice(0, 8) + "01", -1))}: before Saxi`;
    } else {
      for (let y = from; y <= to; y = `${Number(y.slice(0, 4)) + 1}-01-01`) {
        const ds = days.filter((d) => d.slice(0, 4) === y.slice(0, 4));
        const months = [...new Set(ds.map((d) => d.slice(0, 7)))].map((m) => ds.filter((d) => d.startsWith(m) && d >= since)).filter((x) => x.length);
        groups.push({ key: y, days: ds, hex: `’${y.slice(2, 4)}`, label: y.slice(0, 4), scope: "year", beads: months });
      }
    }
    const items: Waypoint[] = groups.reverse().map((g) => {
      const d = dg(g.scope, g.key);
      const top = best(g.days);
      return {
        key: g.key, hex: g.hex, label: g.label, current: g.days.includes(today),
        title: d?.title ?? (projectsOf(g.days) || "No time tracked"),
        line: d?.line ?? (top ? `${MARK[top.type]} ${top.text}` : ""),
        beads: g.beads.map((b) => node(b, b.length === 1)),
        href: href(g.scope, anchor(g.days[0], g.days.at(-1)!, today)),
      };
    });
    const most = Math.max(1, ...items.flatMap((w) => w.beads.map((b) => b.secs)));
    const mine = view === "life" ? undefined : dg(view, from);
    const memories = mine?.memories?.length ? mine.memories
      : ledger.filter((e) => e.type === "win").slice(0, 5).map((e) => ({ day: e.occurred_on, text: e.text }));
    body = (
      <>
        <Head eyebrow={view === "life" ? `Since ${shortDay(since)} ${since.slice(0, 4)}` : ""}
          title={view === "month" ? `${longMonth(from)} ${from.slice(0, 4)}` : view === "year" ? from.slice(0, 4) : "Life"} view={view} nav={nav} />
        <Story d={mine} />
        {view !== "life" && memories.length > 0 && (
          <section className="an-rise mt-5" style={vars({ "--i": 1 })}>
            <h2 className="an-hud an-xs an-mute pb-1.5">Key memories</h2>
            <ul className="flex flex-col gap-2">
              {memories.map((m) => (
                <li key={m.day + m.text}>
                  <Link href={href("day", m.day)} data-zoom={href("day", m.day)} className="an-obj an-obj-big">
                    <span aria-hidden>★</span>
                    <span className="min-w-0">{m.text} <span className="an-hud an-xs an-mute whitespace-nowrap">· {Number(m.day.slice(8))} {monthName(m.day)}</span></span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
        <SequenceMap items={items} most={most} before={before} />
      </>
    );
  }

  return (
    <Zoom key={`${view}:${from}`} out={out} into={into}>
      <main className={cn(hud.variable, "an mx-auto flex w-full max-w-md flex-1 flex-col px-4 pt-3 pb-10")}>{body}</main>
      <FirstVisitGuide id="timeline-zoom" />
    </Zoom>
  );
}

type Nav = { prev: string | null; next: string | null; tabs: { level: Level; href: string }[] };

/**
 * The header: where you are (the sequence and its sync on a week) and ‹ ›. The triangle at the top left opens the five
 * levels (a native popover: a tap outside or Esc closes it, and the tap goes no further; picking one loads a new page).
 */
function Head({ eyebrow, title, view, nav, sync: s }: { eyebrow: string; title: string; view: Level; nav: Nav; sync?: Sync }) {
  const arrow = (to: string | null, label: string, icon: ReactNode) =>
    to ? <Link href={to} aria-label={label} className="an-step">{icon}</Link> : <span className="an-step opacity-30">{icon}</span>;
  return (
    <header>
      {eyebrow && <p className="an-hud an-xs an-mute pl-[30px]">{eyebrow}</p>}
      <div className="mt-0.5 flex items-center gap-1">
        <button type="button" popoverTarget="an-levels" aria-label={`Zoom level: ${view}`} className="an-tri-btn">
          <svg viewBox="0 0 20 20" className="an-tri" aria-hidden><path d="M3.5 5h13L10 16.3z" /></svg>
        </button>
        <h1 className="an-hud an-lg an-glitch min-w-0 flex-1">{title}</h1>
        {s && (
          <p className="flex shrink-0 items-baseline gap-1.5" title={s.pct === null ? "" : `${s.done} of ${s.of} days with a debrief`}>
            <span className="an-hud an-xs an-mute">Sync</span>
            {s.pct === null ? <b className="an-sync">—</b>
              : <b className="an-sync an-count" data-to={s.pct} style={vars({ "--to": s.pct })}><span className="sr-only">{s.pct}%</span></b>}
          </p>
        )}
        {view !== "life" && <span className="-mr-2 flex shrink-0">
          {arrow(nav.prev, "Earlier", <ChevronLeftIcon className="size-5" />)}
          {arrow(nav.next, "Later", <ChevronRightIcon className="size-5" />)}
        </span>}
      </div>
      {s && <div className="an-syncbar" aria-hidden><i style={{ width: `${s.pct ?? 0}%` }} /></div>}
      <span className="an-shield" aria-hidden />
      <nav id="an-levels" popover="auto" className="an-menu" aria-label="Zoom level">
        {nav.tabs.map((t) => (t.level === view
          ? <button key={t.level} type="button" popoverTarget="an-levels" popoverTargetAction="hide" aria-current="true">{t.level}</button>
          : <Link key={t.level} href={t.href}>{t.level}</Link>))}
      </nav>
    </header>
  );
}

/** A week's, a month's or a year's own story, as Claude wrote it in the night run. */
function Story({ d }: { d: Digest | undefined }) {
  if (!d) return null;
  return (
    <section className="an-rise mt-4">
      <h2 className="text-[19px] leading-snug font-semibold">{d.title}</h2>
      {d.story && <p className="mt-1.5 text-[14.5px] leading-relaxed text-foreground/85">{d.story}</p>}
    </section>
  );
}

/** Where the time went: one bar split by project, the biggest four named under it. */
function Where({ byProject, color, label }: { byProject: [string, number][]; color: (id: string) => string; label: (id: string) => string }) {
  const sum = total(byProject);
  if (sum < 60) return <p className="an-rise mt-4 text-sm text-muted-foreground">No time tracked yet.</p>;
  return (
    <section className="an-rise mt-4" aria-label="Where the time went">
      <p className="an-hud an-xs an-mute pb-1.5">Where the time went · {hours(sum)}</p>
      <div className="an-bar flex h-1.5 gap-0.5 overflow-hidden rounded-full">
        {byProject.map(([id, s]) => <span key={id} title={label(id)} style={{ width: `${(s / sum) * 100}%`, background: color(id) }} />)}
      </div>
      <ul className="an-hud an-xs mt-2 flex flex-wrap gap-x-3 gap-y-1">
        {byProject.slice(0, 4).map(([id, s]) => (
          <li key={id} className="flex items-center gap-1.5">
            <span aria-hidden className="size-2 rounded-[2px]" style={{ background: color(id) }} />{label(id)} {hours(s)}
          </li>
        ))}
      </ul>
    </section>
  );
}

type Node = { secs: number; fill: string; halo: boolean; state: "past" | "today" | "future" | "off" };

/** A node: size by hours, its main project's colour, a halo when debriefed; today pulses. */
function NodeMark({ n, cx, cy, most, max }: { n: Node; cx: number; cy: number; most: number; max: number }) {
  if (n.state === "future") return <circle cx={cx} cy={cy} r={4.5} className="an-node-future" />;
  if (n.state === "off" && n.secs < 60) return <circle cx={cx} cy={cy} r={5} className="an-node-off" />;
  if (n.secs < 60 && !n.halo) return <circle cx={cx} cy={cy} r={n.state === "today" ? 5 : 2.5} className={n.state === "today" ? "an-node-future an-pulse" : "an-node-empty"} />;
  const r = n.secs < 60 ? 4 : 4 + (max - 4) * Math.sqrt(n.secs / most);
  return (
    <g className={cn(n.state === "today" && "an-pulse")}>
      {n.halo && <circle cx={cx} cy={cy} r={r + 3.5} className="an-halo" />}
      <circle cx={cx} cy={cy} r={r} style={{ fill: n.secs < 60 ? "var(--brand)" : n.fill }} />
    </g>
  );
}

/**
 * The week: a DNA strand down the left, a node per day; the whole row (node too) opens the day. Each row grows with its
 * words (the strand stretches with it), so a day's title and line are read in full, never cut.
 */
function Week({ days, today, node, secs, digest, own, isOff, best, href }: {
  days: string[]; today: string; node: (d: string) => Node; secs: (d: string) => number; digest: (d: string) => Digest | undefined;
  own: (d: string) => string; isOff: (d: string) => boolean; best: (d: string) => LedgerEvent | undefined; href: (d: string) => string;
}) {
  const most = Math.max(1, ...days.filter((d) => d <= today).map(secs));
  return (
    <ol className="mt-3">
      {days.map((d, i) => {
        const g = digest(d);
        const top = g ? undefined : best(d);
        const title = g?.title ?? (own(d) || (isOff(d) ? "Disconnected from matrix" : d >= today ? "Not yet" : "Nothing recorded"));
        const x = (dir: 1 | -1) => 30 + 18 * (i % 2 ? -dir : dir);
        const row = (
          <>
            <span className="relative w-[60px] shrink-0" aria-hidden>
              <svg className="an-helix absolute inset-0 h-full w-full" viewBox="0 0 60 100" preserveAspectRatio="none">
                <path d={`M30 0C${x(1)} 33 ${x(1)} 67 30 100`} className="an-seg" vectorEffect="non-scaling-stroke" />
                <path d={`M30 0C${x(-1)} 33 ${x(-1)} 67 30 100`} className="an-seg an-seg-2" vectorEffect="non-scaling-stroke" />
                {[25, 75].map((y) => <line key={y} x1={20} x2={40} y1={y} y2={y} className="an-rung" vectorEffect="non-scaling-stroke" style={vars({ "--i": i })} />)}
              </svg>
              <svg className="an-helix absolute top-1/2 left-0 -translate-y-1/2" width="60" height="32" viewBox="0 0 60 32">
                <g className="an-node" style={vars({ "--i": i })}><NodeMark n={node(d)} cx={30} cy={16} most={most} max={12} /></g>
              </svg>
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5 py-3">
              <span className={cn("an-hud an-xs", d === today ? "an-acc" : "an-mute")}>{d === today ? "Today" : short(d)}{secs(d) >= 60 && ` · ${hours(secs(d))}`}</span>
              <span className={cn("text-[15px] leading-snug font-semibold", !g && !own(d) && "font-normal text-muted-foreground")}>{title}</span>
              {g && <span className="text-[13.5px] leading-snug text-muted-foreground">{g.line}</span>}
              {top && <span className="an-obj"><span aria-hidden>{MARK[top.type]}</span><span className="min-w-0">{top.text}</span></span>}
            </span>
          </>
        );
        return (
          <li key={d} className="an-row" style={vars({ "--i": i })}>
            {d > today ? <span className="flex opacity-45">{row}</span>
              : <Link href={href(d)} data-zoom={href(d)} className="flex">{row}</Link>}
          </li>
        );
      })}
    </ol>
  );
}

type Waypoint = { key: string; hex: string; label: string; title: string; line: string; beads: Node[]; href: string; current: boolean };

// The sequence map's helix: a half-turn of HALF px, the strands swinging C px out (0.75·C at the widest), crossing on
// the axis at y = 16 (the hexagon's centre); beads every BEAD px ride on the first strand, a rung across to the second.
const HALF = 48, C = 22, BEAD = 16;
const swing = (y: number) => {
  const k = Math.floor((y - 16) / HALF), u = (y - 16) / HALF - k;
  return 3 * C * u * (1 - u) * (k % 2 ? -1 : 1);                   // a cubic with both handles at C: a parabola in y
};
const half = (y: number, dir: 1 | -1) => `M30 ${y}C${30 + C * dir} ${y + HALF / 3} ${30 + C * dir} ${y + (2 * HALF) / 3} 30 ${y + HALF}`;

/**
 * The board's "Sequence map" on a double helix (his ask: "make it curve like helical, like in the mockups"): each period
 * is a strand of its own, starting where its two strands cross under its hexagon, its days (weeks, months) riding the
 * front strand as beads with a rung across, like base pairs; the strands run on (a pattern, so any height) and fade
 * before the next hexagon. A card beside it has its title and line. Newest first; the current one glows.
 */
function SequenceMap({ items, most, before }: { items: Waypoint[]; most: number; before: string | null }) {
  return (
    <ol className="mt-4 flex flex-col">
      <svg width="0" height="0" className="absolute" aria-hidden>
        <defs>
          <pattern id="an-helix" width="60" height={2 * HALF} y="16" patternUnits="userSpaceOnUse">
            <path d={`${half(0, 1)}${half(HALF, -1).replace(/^M[^C]+/, "")}`} className="an-seg" />
            <path d={`${half(0, -1)}${half(HALF, 1).replace(/^M[^C]+/, "")}`} className="an-seg an-seg-2" />
          </pattern>
        </defs>
      </svg>
      {items.map((w, i) => {
        const h = 42 + w.beads.length * BEAD;
        const y = (k: number) => 44 + k * BEAD;
        return (
          <li key={w.key} className="an-card-wrap" style={vars({ "--i": i })}>
            <Link href={w.href} data-zoom={w.href} className="flex gap-2">
              <span className="relative w-[60px] shrink-0" style={{ minHeight: h }} aria-hidden>
                <svg className="an-helix an-strands absolute inset-0 h-full w-full"><rect y="16" width="60" height="100%" fill="url(#an-helix)" /></svg>
                <svg width="60" height={h} viewBox={`0 0 60 ${h}`} className="an-helix relative">
                  {w.beads.map((_, k) => <line key={k} x1={30 - swing(y(k))} x2={30 + swing(y(k))} y1={y(k)} y2={y(k)} className="an-rung" style={vars({ "--i": k })} />)}
                  {w.beads.map((b, k) => (
                    <g key={k} className="an-node" style={vars({ "--i": k, "--c": i })}><NodeMark n={b} cx={30 + swing(y(k))} cy={y(k)} most={most} max={4.5} /></g>
                  ))}
                  <path d="M30 2L42.1 9L42.1 23L30 30L17.9 23L17.9 9Z" className={cn("an-hex", w.current && "is-current")} />
                  <text x={30} y={20} textAnchor="middle" className="an-hex-l">{w.hex}</text>
                </svg>
              </span>
              <span className={cn("an-seq", w.current && "is-current")}>
                <span className="an-hud an-xs an-mute">{w.label}</span>
                <span className="mt-0.5 text-[15px] leading-snug font-semibold">{w.title}</span>
                {w.line && <span className="mt-0.5 text-[13.5px] leading-snug text-muted-foreground">{w.line}</span>}
              </span>
            </Link>
          </li>
        );
      })}
      {before && <li className="an-hud an-xs an-mute py-2 pl-[68px]">{before}</li>}
    </ol>
  );
}

/** One day as a memory panel: Claude's title and story for it, hours and sync, the strip across the hours; then what came of it. */
function Day({ day, today, rows, off, debriefs, ledger, byProject, digest, line, color, label }: {
  day: string; today: string; rows: Session[]; off: boolean; debriefs: Entry[]; ledger: LedgerEvent[]; byProject: [string, number][];
  digest: Digest | undefined; line: string; color: (id: string) => string; label: (id: string) => string;
}) {
  const strip = dayStrip(rows, day);
  const secs = total(byProject);
  const of = (...types: string[]) => ledger.filter((e) => types.includes(e.type)).sort((a, b) => types.indexOf(a.type) - types.indexOf(b.type));
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const state = debriefs.length ? "synced ✓" : off ? "disconnected from matrix" : day === today ? "not yet" : "no debrief";
  const sessions = rows.filter((s) => localDay(new Date(s.started_at)) === day);
  let k = 0;                                                       // stagger for the sections as the memory loads
  const list = (title: string, items: LedgerEvent[], mark: (e: LedgerEvent) => string) => items.length > 0 && (
    <section className="an-rise mt-5" style={vars({ "--i": ++k })}>
      <h2 className="an-hud an-xs an-mute pb-1">{title}</h2>
      <ul className="flex flex-col gap-1.5">
        {items.map((e) => (
          <li key={e.id} className="an-obj an-obj-big">
            <span aria-hidden>{mark(e)}</span>
            <span className="min-w-0 break-words">
              {e.type === "meeting" && str(e.meta?.start) && <span className="text-muted-foreground tabular-nums">{timeOfDay(str(e.meta?.start))} </span>}
              {e.text}
              {e.type === "pushed" && str(e.meta?.to) && <span className="text-muted-foreground"> · moved to {short(str(e.meta?.to))}</span>}
              {e.type === "decision" && str(e.meta?.why) && <span className="text-muted-foreground"> · because {str(e.meta?.why)}</span>}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );

  return (
    <>
      <section className="an-panel mt-4">
        <p className="an-hud an-xs an-acc">Memory</p>
        <h2 className="an-glitch mt-1.5 text-[18px] leading-snug font-semibold">{digest?.title || line || (off ? "Disconnected from matrix" : day === today ? "Nothing yet today" : "Nothing recorded")}</h2>
        {digest?.story && <p className="mt-1.5 text-[14.5px] leading-relaxed text-foreground/85">{digest.story}</p>}
        <p className="an-hud an-xs an-mute mt-2">{secs >= 60 ? formatDuration(secs) : "No time tracked"} · {state}</p>
        {strip.blocks.length > 0 && (
          <div aria-hidden className="mt-3">
            <div className="an-dstrip">
              {strip.blocks.map((b) => <i key={b.id} style={{ left: `${b.left}%`, width: `${b.width}%`, background: color(b.project_id ?? "") }} />)}
            </div>
            <div className="an-hud an-xs an-mute relative mt-1 h-4">
              {strip.ticks.map((t) => <span key={t.label + t.left} className="absolute -translate-x-1/2" style={{ left: `${t.left}%` }}>{t.label}</span>)}
            </div>
          </div>
        )}
      </section>

      {list("Objectives complete", of("win", "done"), (e) => (e.type === "win" ? "★" : "✓"))}
      {list("Decisions", of("decision"), () => "◆")}
      {list("Next objectives", of("created", "pushed"), () => "›")}
      {list("Ideas and notes", of("idea", "note"), () => "·")}
      {list("Meetings", of("meeting"), () => "○")}

      {secs >= 60 && (
        <section className="an-rise mt-5" style={vars({ "--i": ++k })}>
          <h2 className="an-hud an-xs an-mute pb-1">Time</h2>
          {byProject.map(([id, s]) => (
            <div key={id} className="flex items-center gap-2 py-0.5 text-sm">
              <span aria-hidden className="size-2 rounded-[2px]" style={{ background: color(id) }} />
              <span className="flex-1">{label(id)}</span>
              <span className="tabular-nums">{formatDuration(s)}</span>
            </div>
          ))}
          <ul className="mt-2 flex flex-col gap-1 border-t pt-2">
            {sessions.map((s) => (
              <li key={s.id} className="flex gap-3 text-sm">
                <span className="w-[4.6rem] shrink-0 text-muted-foreground tabular-nums">{timeOfDay(s.started_at)}</span>
                <span className={cn("min-w-0 flex-1", s.auto && "text-muted-foreground")}>{s.title || s.item?.title || label(s.project_id ?? "")}</span>
                <span className="shrink-0 text-muted-foreground tabular-nums">{formatDuration(sessionSeconds(s))}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {debriefs.map((e) => (
        <Link key={e.id} href={`/entries/${e.id}`} className="an-rise mt-4 text-sm font-semibold text-brand" style={vars({ "--i": ++k })}>
          Replay the debrief · {timeOfDay(e.created_at)} ›
        </Link>
      ))}
    </>
  );
}
