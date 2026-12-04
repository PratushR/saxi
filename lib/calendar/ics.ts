// A calendar feed in iCalendar format (Google Calendar's secret address, or any .ics link) → the events in a window,
// each repeating event expanded into its occurrences, with moved and skipped occurrences applied.
import ICAL from "ical.js";
import { Told } from "@/lib/oops";
import { DAY_STARTS_AT_HOUR, zonedTime, zone as userZone } from "@/lib/time";

type Time = InstanceType<typeof ICAL.Time>;
type Event = InstanceType<typeof ICAL.Event>;
type Component = InstanceType<typeof ICAL.Component>;

export type CalEvent = {
  id: string;                 // the UID; a repeat's occurrence adds "|" and its original start
  title: string;
  starts_at: string;          // ISO instants; an all-day event runs from its first day's 04:00 to the 04:00 after it
  ends_at: string;
  all_day: boolean;
  location: string | null;
};

// ponytail: each repeating event is walked from its first occurrence; a daily event since 1970 is ~21,000 steps.
const MAX_STEPS = 25_000;
// One feed's whole budget (W5): the per-event limit above doesn't stop a feed with thousands of repeating events, and
// this runs inside the tick, where the people in the same batch wait for it. Past any of these the feed is refused.
const MAX_EVENTS = 5_000;                                     // kept from the window (yesterday to 30 days ahead)
const MAX_TOTAL_STEPS = 600_000;                              // steps over all its repeating events
const MAX_MS = 8_000;
export const TOO_BIG = "This calendar is too big to read";

const pad = (n: number) => String(n).padStart(2, "0");
const dateOf = (t: Time) => `${t.year}-${pad(t.month)}-${pad(t.day)}`;

/**
 * An iCalendar time as an instant. UTC and zones the file defines (VTIMEZONE) convert exactly; a zone it only names
 * is read as wall-clock time in that zone, and a time with no zone ("floating") as wall-clock time in the user's zone. An all-day
 * date starts at its day's 04:00, so lib/time.ts's localDay gives back the same date.
 */
function instant(t: Time): Date {
  if (t.isDate) return zonedTime(dateOf(t), DAY_STARTS_AT_HOUR);
  const zone = t.zone?.tzid;
  if (zone && zone !== "floating") return t.toJSDate();
  const named = (t as unknown as { timezone?: string }).timezone;
  return zonedTime(dateOf(t), t.hour, t.minute, named || userZone(), t.second);
}

const text = (c: Component, name: string) => String(c.getFirstPropertyValue(name) ?? "").trim();

/** Declined by the calendar's owner (an ATTENDEE line for one of `me` with PARTSTAT=DECLINED). */
function declined(c: Component, me: Set<string>): boolean {
  return c.getAllProperties("attendee").some((a) => {
    const who = String(a.getFirstValue() ?? "").replace(/^mailto:/i, "").toLowerCase();
    return me.has(who) && String(a.getParameter("partstat") ?? "").toUpperCase() === "DECLINED";
  });
}

/**
 * The events between `from` and `to` (anything overlapping the window), soonest first. Cancelled events and events
 * the owner declined are left out. `me`: the owner's email addresses; the calendar's own name counts when it is one
 * (Google names a primary calendar after its email).
 */
export function parseIcs(ics: string, from: Date, to: Date, me: string[] = []): { name: string; events: CalEvent[] } {
  const started = Date.now();
  const root = new ICAL.Component(ICAL.parse(ics));
  for (const tz of root.getAllSubcomponents("vtimezone")) ICAL.TimezoneService.register(tz);
  const name = text(root, "x-wr-calname");
  const mine = new Set([...me, ...(name.includes("@") ? [name] : [])].map((m) => m.toLowerCase()));

  // Exceptions (a moved or renamed occurrence) are related to their own series by UID; { exceptions: [] } stops
  // ical.js from relating every exception in the file to every series.
  const series = new Map<string, Event>();
  const singles: Event[] = [];
  const exceptions: Event[] = [];
  for (const c of root.getAllSubcomponents("vevent")) {
    const e = new ICAL.Event(c, { exceptions: [] });
    if (e.isRecurrenceException()) exceptions.push(e);
    else if (e.isRecurring()) series.set(e.uid, e);
    else singles.push(e);
  }
  for (const x of exceptions) {
    const master = series.get(x.uid);
    if (master) master.relateException(x);
    else singles.push(x);                                  // an instance of a series this feed doesn't carry
  }

  const events: CalEvent[] = [];
  const add = (e: Event, start: Time, end: Time, id: string) => {
    if (text(e.component, "status").toUpperCase() === "CANCELLED" || declined(e.component, mine)) return;
    const [s, f] = [instant(start), instant(end)];
    if (f.getTime() <= from.getTime() || s.getTime() >= to.getTime()) return;
    if (events.length >= MAX_EVENTS) throw new Told(TOO_BIG);
    events.push({
      id, title: e.summary?.trim() || "", starts_at: s.toISOString(), ends_at: new Date(Math.max(f.getTime(), s.getTime())).toISOString(),
      all_day: start.isDate, location: e.location?.trim() || null,
    });
  };

  for (const e of singles) add(e, e.startDate, e.endDate, e.isRecurrenceException() ? `${e.uid}|${e.recurrenceId.toString()}` : e.uid);
  const stop = to.getTime() + 7 * 86_400_000;              // an occurrence moved into the window from just after it
  let steps = 0;
  for (const s of series.values()) {
    const it = s.iterator();
    for (let step = 0, next = it.next(); next && step < MAX_STEPS; next = it.next(), step++) {
      if (++steps > MAX_TOTAL_STEPS || (steps % 1_000 === 0 && Date.now() - started > MAX_MS)) throw new Told(TOO_BIG);
      if (instant(next).getTime() > stop) break;
      const o = s.getOccurrenceDetails(next);
      add(o.item, o.startDate, o.endDate, `${s.uid}|${next.toString()}`);
    }
  }
  return { name, events: events.sort((a, b) => a.starts_at.localeCompare(b.starts_at) || a.id.localeCompare(b.id)) };
}

/** The owner's email from a Google Calendar address (…/calendar/ical/<email>/private-…/basic.ics), if it has one. */
export function ownerOf(url: string): string | null {
  const m = /\/calendar\/ical\/([^/]+)\//.exec(url);
  const who = m ? decodeURIComponent(m[1]) : "";
  return who.includes("@") ? who.toLowerCase() : null;
}
