// Which nudges are due right now (BUILD_PLAN "Scheduler, nudges and weekly review"). Pure: the tick loads the
// state, this decides, lib/tick/nudges.ts claims and sends. At most two a day (morning, evening) plus the review.
import { addDays, dayOfWeek, daysBetween, localDay, onDayAt, weekday } from "@/lib/time";

export type NudgeKind = "morning" | "evening" | "review" | "month";
export type Nudge = { kind: NudgeKind; title: string; body: string; url: string };

export type NudgeState = {
  now: Date;
  times: { morning: string | null; evening: string | null; review: { dow: number; at: string } | null };   // null = off
  sent: NudgeKind[];                                // already sent this local day
  enteredToday: boolean;                            // anything captured today (archived captures don't count)
  lastEntryDay: string | null;                      // local day of the latest capture before today
  picks: number;
  dueToday: number;                                 // open tasks due today that aren't picks
  meetings: number;                                 // timed calendar events today
  promises: { title: string; due: string }[];       // open commitments due in the next 7 days, soonest first
  slipping: { title: string; times: number }[];     // moved 3+ times since last decided on, most first
  saidYesterday?: string;                           // the body of yesterday's morning message, if it reached a device
  reviewReady: boolean;                             // this week's review is built
  monthReady?: boolean;                             // on the 1st: last month's review is built
  off?: number[];                                   // disconnect days (0 = Sunday … 6): no debrief expected, no morning message
};

/** A nudge that couldn't go out within 2 hours of its time (the tick was down) is skipped, not sent late. */
export const LATE_MS = 2 * 3_600_000;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function dueAt(clock: string | null, now: Date): boolean {
  if (!clock) return false;
  const at = onDayAt(localDay(now), clock).getTime();
  return now.getTime() >= at && now.getTime() - at < LATE_MS;
}

/** "Thursday", or "today" / "tomorrow". */
function when(day: string, today: string): string {
  const n = daysBetween(today, day);
  return n === 0 ? "today" : n === 1 ? "tomorrow" : weekday(day);
}

/** The morning brief: only when the day holds something, never on a disconnect day. Its copy follows BUILD_PLAN's ("Today: 3 picks, 1 promise due Thursday."). */
export function morningBrief(s: NudgeState): Nudge | null {
  const today = localDay(s.now);
  if (s.off?.includes(dayOfWeek(today))) return null;
  const parts = [
    s.picks ? plural(s.picks, "pick") : null,
    s.meetings ? plural(s.meetings, "meeting") : null,
    s.dueToday ? `${s.dueToday} due` : null,
    s.promises.length === 1 ? `1 promise due ${when(s.promises[0].due, today)}` : s.promises.length > 1 ? `${s.promises.length} promises this week` : null,
  ].filter(Boolean);
  // The task yesterday's message named isn't named again today: the next one in line, or none.
  const slip = s.slipping.find((t) => !s.saidYesterday?.startsWith(`“${t.title}” moved `));
  if (!parts.length && !slip) return null;
  return {
    kind: "morning",
    title: parts.length ? `Today: ${parts.join(", ")}.` : "Today",
    body: slip ? `“${slip.title}” moved ${slip.times} times. Break it down or drop it?` : "",
    url: "/time/tasks",
  };
}

/** The evening nudge, only on a day with no capture yet and not a disconnect day; after 2 or more silent days it asks for a catch-up instead. */
export function eveningNudge(s: NudgeState): Nudge | null {
  const today = localDay(s.now);
  const off = s.off ?? [];
  if (s.enteredToday || off.includes(dayOfWeek(today))) return null;
  // Disconnect days between the last capture and today aren't silent days.
  let quiet = 0;
  for (let d = s.lastEntryDay ? addDays(s.lastEntryDay, 1) : today; d < today; d = addDays(d, 1)) if (!off.includes(dayOfWeek(d))) quiet++;
  const silent = quiet >= 1;
  if (silent) {
    const since = s.lastEntryDay && daysBetween(s.lastEntryDay, today) <= 6 ? weekday(s.lastEntryDay) : "last time";
    return { kind: "evening", title: `No backlog. Just the 3 biggest things since ${since}.`, body: "", url: "/capture" };
  }
  return { kind: "evening", title: "60 seconds: what happened today?", body: "", url: "/capture" };
}

export function dueNudges(s: NudgeState): Nudge[] {
  const today = localDay(s.now);
  const out: Nudge[] = [];
  if (!s.sent.includes("morning") && dueAt(s.times.morning, s.now)) {
    const n = morningBrief(s);
    if (n) out.push(n);
  }
  if (!s.sent.includes("evening") && dueAt(s.times.evening, s.now)) {
    const n = eveningNudge(s);
    if (n) out.push(n);
  }
  const r = s.times.review;
  if (r && !s.sent.includes("review") && s.reviewReady && dayOfWeek(today) === r.dow && dueAt(r.at, s.now)) {
    out.push({ kind: "review", title: "Your week in 60 seconds is ready.", body: "", url: "/review/week" });
  }
  if (r && !s.sent.includes("month") && s.monthReady && today.slice(8) === "01" && dueAt(r.at, s.now)) {
    out.push({ kind: "month", title: "Your month is ready. Talk it through?", body: "", url: "/review/month" });
  }
  return out;
}

/** The week a review covers: the 7 local days ending on the review day (Monday to Sunday by default). */
export const reviewWeek = (day: string) => ({ start: addDays(day, -6), end: day });
