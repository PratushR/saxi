// Which nudges are due right now (BUILD_PLAN "Scheduler, nudges and weekly review"). Pure: the tick loads the
// state, this decides, lib/tick/nudges.ts claims and sends. At most two a day (morning, evening) plus the review.
// An account with an order (lib/order.ts) gets that order's one step in the same two slots, and nothing else in them.
import { nextWorkday, type Step } from "@/lib/order";
import { addDays, dayOfWeek, daysBetween, localDay, onDayAt, weekday } from "@/lib/time";

export type NudgeKind = "morning" | "evening" | "review" | "month";
/** `to`: the devices it is for, when it isn't for all of them. */
export type Nudge = { kind: NudgeKind; title: string; body: string; url: string; to?: "computer" | "phone" };

export type OrderState = {
  won: boolean;                                     // this week's is ticked: all of it is out
  stepOn: (day: string) => Step | null;             // the step that is theirs to do on a day; null: what they recorded waits for its day
  satAt?: Date | null;                              // when they sat down at the computer today, null: not yet; left out: no computer to go by
  onIt: number;                                     // minutes on a recording or a publishing today
  unsaid: boolean;                                  // WORKED minutes on one the weekday before and no word since: it may be finished
  said: { title: string; body: string }[];          // the last 14 days' messages, oldest first
};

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
  order?: OrderState;                               // only for an account that switched it on and has one
};

/** A nudge that couldn't go out within 2 hours of its time (the tick was down) is skipped, not sent late. */
export const LATE_MS = 2 * 3_600_000;
/** Minutes on a recording or a publishing that count as a day with the work in it. */
export const WORKED = 30;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const inTime = (at: Date, now: Date) => now >= at && now.getTime() - at.getTime() < LATE_MS;
const dueAt = (clock: string | null, now: Date) => clock !== null && inTime(onDayAt(localDay(now), clock), now);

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

type Words = { title: string; body: string };
const say = (title: string, body = ""): Words => ({ title, body });
const stop = (s: string) => (/[.!?…]$/.test(s) ? s : `${s}.`);
const lower = (s: string) => s[0].toLowerCase() + s.slice(1);     // after a colon: "record video 2"

/** The step in words, never the same two days running (stepNudges picks). None of them offers to move, shrink or drop it. */
function morningWords(step: Step): Words[] {
  const it = stop(step.words), low = lower(it);
  return step.line
    ? [say(it, `It starts: “${step.line}”`), say(`First today: ${low}`), say(`“${step.line}”`, `That's the first line. ${it}`)]
    : [say(it), say(`First today: ${low}`), say(`Before anything else: ${low}`)];
}
function eveningWords(step: Step, day: string): Words[] {
  if (step.kind === "say") return [say(stop(step.words), "Two minutes, now?"), say(stop(`Tell me the points of ${step.name}`), "I'll write them down.")];
  const low = lower(stop(step.words));
  return [say(`${day[0].toUpperCase()}${day.slice(1)}: ${low}`), say(`Ready for ${day}: ${low}`)];
}

/**
 * The order's one step, Monday to Friday: in the morning where they work, in the evening on their phone. Quiet once the
 * week is won, and on a day without a step, its evening included: what they recorded waits for its day. One at a time:
 * with both due (they sat down late), the evening's goes with the next tick.
 */
export function stepNudges(s: NudgeState, o: OrderState): Nudge[] {
  const today = localDay(s.now), off = s.off ?? [];
  if (o.won || [0, 6, ...off].includes(dayOfWeek(today))) return [];
  const last = (w: Words) => o.said.findLastIndex((m) => m.title === w.title && m.body === w.body);
  const send = (kind: "morning" | "evening", step: Step, all: Words[]): Nudge[] => [{
    kind, ...all.sort((a, b) => last(a) - last(b))[0],             // the wording used longest ago
    url: step.kind === "say" ? "/capture" : `/time/tasks?open=${step.id}`, to: kind === "morning" ? "computer" : "phone",
  }];

  const step = o.stepOn(today);
  if (!step) return [];
  // The moment they sit down; with no computer to go by, their morning time.
  const due = o.satAt === undefined ? dueAt(s.times.morning, s.now) : o.satAt !== null && inTime(o.satAt, s.now);
  if (due && s.times.morning && !o.unsaid && !s.sent.includes("morning")) return send("morning", step, morningWords(step));

  // Only on a day without a word and without the work, and only about the next weekday: never whether today happened.
  const next = nextWorkday(today, off);
  const then = o.stepOn(next);
  if (then && dueAt(s.times.evening, s.now) && !s.enteredToday && o.onIt < WORKED && !s.sent.includes("evening"))
    return send("evening", then, eveningWords(then, when(next, today)));
  return [];
}

export function dueNudges(s: NudgeState): Nudge[] {
  const today = localDay(s.now);
  const out = s.order ? stepNudges(s, s.order) : [];
  if (!s.order && !s.sent.includes("morning") && dueAt(s.times.morning, s.now)) {
    const n = morningBrief(s);
    if (n) out.push(n);
  }
  if (!s.order && !s.sent.includes("evening") && dueAt(s.times.evening, s.now)) {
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
