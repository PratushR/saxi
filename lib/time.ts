// All date logic for Sakshi lives here. Days are local (the user's own time zone) and end at 04:00,
// so a 1 a.m. debrief counts for the day it describes. Days are 'YYYY-MM-DD' strings.

/** The zone when nothing says otherwise: tools, tests and evals run as the owner. */
export const DEFAULT_TZ = process.env.APP_TIMEZONE ?? "Asia/Kolkata";
export const DAY_STARTS_AT_HOUR = 4;

// Whose zone: on the server, the request's or the tick's user (lib/request-user.ts registers it); on the phone, the
// "tz" cookie that proxy.ts copies from the login token. Read once: a changed zone takes effect on the next load.
let zoneSource: () => string | undefined = () => undefined;
const cookieZone = typeof document === "undefined"
  ? undefined
  : decodeURIComponent(/(?:^|; )tz=([^;]*)/.exec(document.cookie)?.[1] ?? "") || undefined;

export function setZoneSource(source: () => string | undefined) {
  zoneSource = source;
}

/** The current user's IANA time zone. */
export function zone(): string {
  return zoneSource() ?? cookieZone ?? DEFAULT_TZ;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// Building an Intl.DateTimeFormat is the slow part of formatting (on a phone, a fraction of a millisecond each), and
// every list row formats dates on every render: each format is built once, on first use, and kept. (Building them on
// each call was most of the time a keystroke took in a note, 2026-10-20.)
// Each is built once per zone.
const perZone = (make: (timeZone: string) => Intl.DateTimeFormat) => {
  const made = new Map<string, Intl.DateTimeFormat>();
  return () => {
    const tz = zone();
    let f = made.get(tz);
    if (!f) {
      try { f = make(tz); } catch { f = make(DEFAULT_TZ); }            // an unknown zone name counts as the default
      made.set(tz, f);
    }
    return f;
  };
};
const once = (make: () => Intl.DateTimeFormat) => {
  let f: Intl.DateTimeFormat | undefined;
  return () => (f ??= make());
};
const calendarFormat = perZone((timeZone) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }));
const monthFormat = once(() => new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" }));
const clockFormat = perZone((timeZone) => new Intl.DateTimeFormat("en-IN", { timeZone, hour: "numeric", minute: "2-digit" }));
const inputFormat = perZone((timeZone) => new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }));
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Calendar date of an instant in the user's zone, ignoring the 04:00 boundary. */
function calendarDate(at: Date): string {
  return calendarFormat().format(at);
}

/** The local day an instant belongs to: before 04:00 still counts as the previous day. */
export function localDay(at: Date = new Date()): string {
  return calendarDate(new Date(at.getTime() - DAY_STARTS_AT_HOUR * 3_600_000));
}

const utc = (day: string) => new Date(`${day}T00:00:00Z`);

export function addDays(day: string, n: number): string {
  const d = utc(day);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Whole days from a to b (b - a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((utc(b).getTime() - utc(a).getTime()) / 86_400_000);
}

export function weekday(day: string): string {
  return WEEKDAYS[utc(day).getUTCDay()];
}

/** Monday of the week a day is in (weeks run Monday to Sunday). */
export function weekStart(day: string): string {
  return addDays(day, -((utc(day).getUTCDay() + 6) % 7));
}

/** The ISO week number of a day (weeks run Monday to Sunday; week 1 holds the year's first Thursday). */
export function isoWeek(day: string): number {
  const thursday = addDays(weekStart(day), 3);
  return Math.floor(daysBetween(`${thursday.slice(0, 4)}-01-01`, thursday) / 7) + 1;
}

/** "Oct". */
export const monthName = (day: string) => MONTHS[utc(day).getUTCMonth()];

/** "October". */
export const longMonth = (day: string) => monthFormat().format(utc(day));

/** "Sat 10 Oct". */
export function shortDay(day: string): string {
  const d = utc(day);
  return `${weekday(day).slice(0, 3)} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** "Today", "Yesterday", else "Sat 10 Oct". */
export function dayLabel(day: string, today: string): string {
  const diff = daysBetween(day, today);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return shortDay(day);
}

/** 0 = Sunday … 6 = Saturday, like settings.weekly_review_dow. */
export function dayOfWeek(day: string): number {
  return utc(day).getUTCDay();
}

/** The first day from `day` on that isn't a disconnect day (`off`: 0 = Sunday … 6); with all seven off, `day` itself. */
export function skipDaysOff(day: string, off: number[]): string {
  for (let i = 0; i < 7; i++) if (!off.includes(dayOfWeek(addDays(day, i)))) return addDays(day, i);
  return day;
}

/**
 * When a clock time ("21:30" or "21:30:00") happens on a local day. A local day runs from 04:00 to 04:00, so
 * "00:30" is the night after it, not the morning before.
 */
export function onDayAt(day: string, clock: string): Date {
  const [h, m] = clock.split(":").map(Number);
  return zonedTime(h < DAY_STARTS_AT_HOUR ? addDays(day, 1) : day, h, m);
}

/** "Tuesday 13 October": the heading of the Today screen. */
export function longDay(day: string): string {
  const d = utc(day);
  const month = monthFormat().format(d);
  return `${weekday(day)} ${d.getUTCDate()} ${month}`;
}

/** "Friday the 16th": a day named so it can't pass for the same weekday a week earlier or later. */
export function weekdayThe(day: string): string {
  const n = utc(day).getUTCDate();
  return `${weekday(day)} the ${n}${n > 3 && n < 21 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

/** A countdown to a day: "today", "tomorrow", "in 3 days"; null once it has passed. */
export function inDays(day: string, today: string): string | null {
  const n = daysBetween(today, day);
  if (n < 0) return null;
  return n === 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`;
}

/** One line per day, 7 days back to 14 ahead, for resolving relative dates in prompts. */
export function calendarBlock(today: string): string {
  const lines: string[] = [];
  for (let i = -7; i <= 14; i++) {
    const day = addDays(today, i);
    const tag = i === -1 ? " (yesterday)" : i === 0 ? " (today)" : i === 1 ? " (tomorrow)" : "";
    lines.push(`${day} ${weekday(day).slice(0, 3)}${tag}`);
  }
  return lines.join("\n");
}

// ---- Clock times and sessions (the Time mode) ----

// One formatter per time zone (building one is the slow part); an unknown zone name maps to the default's.
const zoneFormats = new Map<string, Intl.DateTimeFormat>();
function zoneFormat(tz: string): Intl.DateTimeFormat {
  let f = zoneFormats.get(tz);
  if (!f) {
    const options = {
      hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    } as const;
    try { f = new Intl.DateTimeFormat("en-US", { ...options, timeZone: tz }); } catch { f = zoneFormat(DEFAULT_TZ); }
    zoneFormats.set(tz, f);
  }
  return f;
}

/** Offset of a time zone (default: the user's) from UTC at an instant, in ms. */
function tzOffset(at: Date, tz = zone()): number {
  const p = Object.fromEntries(zoneFormat(tz).formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at.getTime() / 1000) * 1000;
}

/**
 * The instant a wall-clock time happens on a calendar date in a time zone (default: the user's; an unknown zone name
 * counts as the default). The offset is taken a second time at the first answer, so a time near a daylight-saving switch lands right.
 */
export function zonedTime(date: string, hour: number, minute = 0, tz = zone(), second = 0): Date {
  const guess = utc(date).getTime() + ((hour * 60 + minute) * 60 + second) * 1000;
  const first = guess - tzOffset(new Date(guess), tz);
  return new Date(guess - tzOffset(new Date(first), tz));
}

// A day's start never changes, and Reports asks for the same few days thousands of times (each day × each session),
// each answer two time-zone lookups: most of the 0.3-0.7 s Reports froze for on a phone-speed CPU (2026-10-20).
const dayStarts = new Map<string, number>();

/** When a local day begins: its date at 04:00 in the user's zone. */
export function dayStart(day: string): Date {
  const key = `${zone()} ${day}`;
  let at = dayStarts.get(key);
  if (at === undefined) dayStarts.set(key, (at = zonedTime(day, DAY_STARTS_AT_HOUR).getTime()));
  return new Date(at);
}

/** Seconds of [start, end) that fall inside [from, to). */
export function overlapSeconds(start: Date, end: Date, from: Date, to: Date): number {
  return Math.max(0, (Math.min(end.getTime(), to.getTime()) - Math.max(start.getTime(), from.getTime())) / 1000);
}

/** Seconds of [start, end) inside a local day, so a session past 04:00 counts toward both days. */
export function secondsInDay(start: Date, end: Date, day: string): number {
  return overlapSeconds(start, end, dayStart(day), dayStart(addDays(day, 1)));
}

/** "1:04:09" for the running timer, "4:09" under an hour. */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const [h, m, sec] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60];
  const two = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(sec)}` : `${m}:${two(sec)}`;
}

/** "2h 04m", "47m", "38s". */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s}s`;
  const [h, m] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60)];
  return h === 0 ? `${m}m` : `${h}h ${String(m).padStart(2, "0")}m`;
}

/** "just now", "20 min ago", "3 h ago", "yesterday", "4 days ago": how long since a tidy, by local days past a day. */
export function ago(at: Date | string, now: Date): string {
  const min = Math.floor((now.getTime() - new Date(at).getTime()) / 60_000);
  if (min < 2) return "just now";
  if (min < 60) return `${min} min ago`;
  const days = daysBetween(localDay(new Date(at)), localDay(now));
  if (days === 0) return `${Math.floor(min / 60)} h ago`;
  return days === 1 ? "yesterday" : `${days} days ago`;
}

/** "3:42 pm" in the user's zone. */
export function timeOfDay(at: Date | string): string {
  return clockFormat().format(new Date(at));
}

/** A clock time the way it is said: "16:00" → "4 pm", "11:30" → "11:30 am". Anything else comes back as it was. */
export function clock12(hhmm: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return hhmm;
  const h = Number(m[1]);
  return `${h % 12 || 12}${m[2] === "00" ? "" : `:${m[2]}`} ${h < 12 ? "am" : "pm"}`;
}

/** "14:32" in the user's zone: what <input type="time"> shows. */
export function toTimeInput(at: Date | string): string {
  return inputFormat().format(new Date(at));
}

/** More than this far past the end, a picked time means the previous evening; less is a slip. */
const OVERNIGHT_MS = 12 * 3_600_000;

/**
 * "I forgot to hit start": a bare "HH:MM" becomes the most recent instant before `end` that shows that
 * time in the user's zone, so a start can cross midnight with no date field. Null when it can't be honoured.
 */
export function resolveStartTime(value: string, end: Date): Date | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  const date = calendarDate(end);
  const candidate = zonedTime(date, Number(m[1]), Number(m[2]));
  const delta = candidate.getTime() - end.getTime();
  if (delta < 0) return candidate;
  if (delta < OVERNIGHT_MS) return null;
  return zonedTime(addDays(date, -1), Number(m[1]), Number(m[2]));
}

/**
 * "I stopped earlier": a bare "HH:MM" becomes the first instant after `start` that shows that time in the user's zone, so an
 * end can cross midnight with no date field. Null when that is later than `latest` (the old end, or now).
 */
export function resolveEndTime(value: string, start: Date, latest: Date): Date | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  const date = calendarDate(start);
  let at = zonedTime(date, Number(m[1]), Number(m[2]));
  if (at.getTime() <= start.getTime()) at = zonedTime(addDays(date, 1), Number(m[1]), Number(m[2]));
  return at.getTime() > latest.getTime() ? null : at;
}

/**
 * The stretch of a local day the timer's strip draws: 06:00 to midnight, widened to cover any span outside it
 * (never past the day's own 04:00 to 04:00), with a tick every 3 hours ("6a", "12p", "12a").
 */
export function dayWindow(day: string, spans: [Date, Date][]): { start: Date; end: Date; ticks: { at: Date; label: string }[] } {
  const lo = dayStart(day).getTime();
  const hi = dayStart(addDays(day, 1)).getTime();
  let start = zonedTime(day, 6).getTime();
  let end = zonedTime(day, 24).getTime();
  for (const [s, e] of spans) {
    start = Math.min(start, Math.max(lo, s.getTime()));
    end = Math.max(end, Math.min(hi, e.getTime()));
  }
  const ticks: { at: Date; label: string }[] = [];
  for (let h = 6; h <= 27; h += 3) {
    const at = zonedTime(day, h);
    if (at.getTime() >= start && at.getTime() <= end) ticks.push({ at, label: `${h % 12 === 0 ? 12 : h % 12}${h % 24 < 12 ? "a" : "p"}` });
  }
  return { start: new Date(start), end: new Date(end), ticks };
}

/** One-tap days for a task: Today, Tomorrow, This weekend (Saturday, offered Monday to Thursday), Next week (Monday). */
export function quickDates(today: string): { label: string; day: string }[] {
  const dow = (utc(today).getUTCDay() + 6) % 7;                       // Monday 0 … Sunday 6
  const all = [
    { label: "Today", day: today },
    { label: "Tomorrow", day: addDays(today, 1) },
    ...(dow < 4 ? [{ label: "This weekend", day: addDays(today, 5 - dow) }] : []),
    { label: "Next week", day: addDays(weekStart(today), 7) },
  ];
  return all.filter((d, i) => all.findIndex((x) => x.day === d.day) === i);
}

/** "NOW: Saturday 2026-10-10 21:42 Asia/Kolkata. ..." including the after-midnight case. */
export function nowLine(at: Date): string {
  const date = calendarDate(at);
  const time = inputFormat().format(at);
  const day = localDay(at);
  const head = `NOW: ${weekday(date)} ${date} ${time} ${zone()}. A day ends at 0${DAY_STARTS_AT_HOUR}:00`;
  return date === day ? `${head}.` : `${head}, so this still counts as ${weekday(day)} ${day}.`;
}
