import { describe, expect, it } from "vitest";
import {
  addDays, ago, calendarBlock, clock12, dayLabel, dayStart, dayWindow, daysBetween, formatClock, formatDuration, localDay, nowLine,
  inDays, longDay, quickDates, resolveEndTime, resolveStartTime, secondsInDay, skipDaysOff, timeOfDay, toTimeInput,
  weekStart, weekdayThe, zonedTime,
} from "./time";

const ist = (s: string) => new Date(`${s}+05:30`);

describe("localDay (Asia/Kolkata, day ends 04:00)", () => {
  it("evening belongs to the same day", () => expect(localDay(ist("2026-10-10T21:42:00"))).toBe("2026-10-10"));
  it("1 a.m. still counts as the previous day", () => expect(localDay(ist("2026-10-11T01:12:00"))).toBe("2026-10-10"));
  it("03:59 is the previous day, 04:00 is the new day", () => {
    expect(localDay(ist("2026-10-11T03:59:00"))).toBe("2026-10-10");
    expect(localDay(ist("2026-10-11T04:00:00"))).toBe("2026-10-11");
  });
  it("converts UTC instants to IST", () => expect(localDay(new Date("2026-10-10T22:40:00Z"))).toBe("2026-10-11"));
});

describe("calendar", () => {
  const block = calendarBlock("2026-10-10").split("\n");
  it("runs 7 days back to 14 ahead", () => {
    expect(block).toHaveLength(22);
    expect(block[0]).toBe("2026-10-03 Sat");
    expect(block[21]).toBe("2026-10-24 Sat");
  });
  it("marks yesterday, today, tomorrow", () => {
    expect(block).toContain("2026-10-09 Fri (yesterday)");
    expect(block).toContain("2026-10-10 Sat (today)");
    expect(block).toContain("2026-10-11 Sun (tomorrow)");
  });
  it("lists Tuesday 2026-10-13, so 'by Tuesday' on Sat 10 Oct can resolve", () =>
    expect(block).toContain("2026-10-13 Tue"));
});

describe("day math", () => {
  it("rolls over months", () => expect(addDays("2026-10-31", 1)).toBe("2026-11-01"));
  it("counts days between", () => expect(daysBetween("2026-10-08", "2026-10-10")).toBe(2));
  it("finds the week's Monday", () => {
    expect(weekStart("2026-10-10")).toBe("2026-10-05");    // Saturday
    expect(weekStart("2026-10-05")).toBe("2026-10-05");    // Monday itself
    expect(weekStart("2026-10-11")).toBe("2026-10-05");    // Sunday ends the week
  });
  it("labels days", () => {
    expect(dayLabel("2026-10-10", "2026-10-10")).toBe("Today");
    expect(dayLabel("2026-10-09", "2026-10-10")).toBe("Yesterday");
    expect(dayLabel("2026-10-06", "2026-10-10")).toBe("Tue 6 Oct");
  });
});

describe("skipDaysOff (disconnect days)", () => {
  it("gives the first day from a day on that isn't off", () => {
    expect(skipDaysOff("2026-10-11", [0])).toBe("2026-10-12");             // Sunday off: Monday
    expect(skipDaysOff("2026-10-30", [5, 6, 0])).toBe("2026-11-02");       // Friday to Sunday off, over a month's end
    expect(skipDaysOff("2026-10-14", [0])).toBe("2026-10-14");             // a Wednesday: the day itself
    expect(skipDaysOff("2026-10-11", [])).toBe("2026-10-11");
  });
  it("gives the day itself when all seven are off", () =>
    expect(skipDaysOff("2026-10-11", [0, 1, 2, 3, 4, 5, 6])).toBe("2026-10-11"));
});

describe("sessions across the 04:00 day boundary", () => {
  it("a day starts at 04:00 IST", () => expect(dayStart("2026-10-10").toISOString()).toBe("2026-10-09T22:30:00.000Z"));
  it("a session past midnight stays on the same day", () => {
    const [s, e] = [ist("2026-10-10T23:40:00"), ist("2026-10-11T00:20:00")];
    expect(secondsInDay(s, e, "2026-10-10")).toBe(40 * 60);
    expect(secondsInDay(s, e, "2026-10-11")).toBe(0);
  });
  it("a session past 04:00 splits between the two days", () => {
    const [s, e] = [ist("2026-10-11T03:30:00"), ist("2026-10-11T04:15:00")];
    expect(secondsInDay(s, e, "2026-10-10")).toBe(30 * 60);
    expect(secondsInDay(s, e, "2026-10-11")).toBe(15 * 60);
  });
});

describe("clock formats", () => {
  it("timer clock", () => {
    expect(formatClock(249)).toBe("4:09");
    expect(formatClock(3849)).toBe("1:04:09");
  });
  it("durations", () => {
    expect(formatDuration(38)).toBe("38s");
    expect(formatDuration(47 * 60)).toBe("47m");
    expect(formatDuration(2 * 3600 + 4 * 60)).toBe("2h 04m");
  });
  it("time of day and time-input value in IST", () => {
    expect(timeOfDay(ist("2026-10-10T15:42:00"))).toBe("3:42 pm");
    expect(toTimeInput(new Date("2026-10-10T03:35:00Z"))).toBe("09:05");
  });
});

// A time input hands back a bare wall-clock time; getting the day wrong turns a 20-minute fix into a
// 24-hour session. Ported from the time tracker's tests/start-time.test.ts.
describe("resolveStartTime", () => {
  const end = ist("2026-08-20T14:32:00");
  const lateEnd = ist("2026-08-20T00:20:00");
  it("an earlier time lands on the day the session ended", () =>
    expect(resolveStartTime("13:15", end)).toEqual(ist("2026-08-20T13:15:00")));
  it("midnight is a valid start for a session that ended after it", () =>
    expect(resolveStartTime("00:00", lateEnd)).toEqual(ist("2026-08-20T00:00:00")));
  it("a late evening time rolls back to yesterday", () =>
    expect(resolveStartTime("23:40", lateEnd)).toEqual(ist("2026-08-19T23:40:00")));
  it("the rollback never makes a session longer than half a day", () =>
    expect(resolveStartTime("12:21", lateEnd)).toEqual(ist("2026-08-19T12:21:00")));
  it("a time shortly after the end is refused, not rolled back a day", () => {
    expect(resolveStartTime("15:00", end)).toBeNull();
    expect(resolveStartTime("14:32", end)).toBeNull();          // the end minute itself
    expect(resolveStartTime("12:19", lateEnd)).toBeNull();      // 11h59m past the end: still a slip
  });
  it("junk and out-of-range times are refused", () => {
    for (const v of ["", "13", "ab:cd", "25:00", "13:99"]) expect(resolveStartTime(v, end)).toBeNull();
  });
});

// "I stopped earlier" picks a time after the start; a slip past the old end is refused, never turned into tomorrow.
describe("resolveEndTime", () => {
  const start = ist("2026-10-12T10:42:00");
  const latest = ist("2026-10-12T16:07:00");
  it("a time after the start lands on the start's day", () =>
    expect(resolveEndTime("13:15", start, latest)).toEqual(ist("2026-10-12T13:15:00")));
  it("a time before the start means after midnight", () =>
    expect(resolveEndTime("00:30", ist("2026-10-12T22:10:00"), ist("2026-10-13T01:00:00"))).toEqual(ist("2026-10-13T00:30:00")));
  it("later than the old end is refused", () => {
    expect(resolveEndTime("16:30", start, latest)).toBeNull();
    expect(resolveEndTime("09:00", start, latest)).toBeNull();          // tomorrow 9 am
  });
  it("junk is refused", () => expect(resolveEndTime("25:00", start, latest)).toBeNull());
});

describe("dayWindow", () => {
  const day = "2026-10-12";
  it("06:00 to midnight, ticks every 3 hours", () => {
    const w = dayWindow(day, [[ist("2026-10-12T09:05:00"), ist("2026-10-12T10:20:00")]]);
    expect(w.start).toEqual(ist("2026-10-12T06:00:00"));
    expect(w.end).toEqual(ist("2026-10-13T00:00:00"));
    expect(w.ticks.map((t) => t.label)).toEqual(["6a", "9a", "12p", "3p", "6p", "9p", "12a"]);
  });
  it("widens for an early start and a late night, but stays inside 04:00 to 04:00", () => {
    const w = dayWindow(day, [[ist("2026-10-12T03:00:00"), ist("2026-10-12T05:00:00")], [ist("2026-10-13T01:00:00"), ist("2026-10-13T05:00:00")]]);
    expect(w.start).toEqual(ist("2026-10-12T04:00:00"));
    expect(w.end).toEqual(ist("2026-10-13T04:00:00"));
    expect(w.ticks.at(-1)?.label).toBe("3a");
  });
});

describe("quickDates", () => {
  const labels = (today: string) => quickDates(today).map((d) => `${d.label} ${d.day}`);
  it("Monday: today, tomorrow, Saturday, next Monday", () =>
    expect(labels("2026-10-12")).toEqual(["Today 2026-10-12", "Tomorrow 2026-10-13", "This weekend 2026-10-17", "Next week 2026-10-19"]));
  it("Friday: no weekend chip (it is tomorrow)", () =>
    expect(labels("2026-10-16")).toEqual(["Today 2026-10-16", "Tomorrow 2026-10-17", "Next week 2026-10-19"]));
  it("Sunday: next week is tomorrow, shown once", () =>
    expect(labels("2026-10-18")).toEqual(["Today 2026-10-18", "Tomorrow 2026-10-19"]));
});

describe("nowLine", () => {
  it("plain evening", () =>
    expect(nowLine(ist("2026-10-10T21:42:00"))).toBe("NOW: Saturday 2026-10-10 21:42 Asia/Kolkata. A day ends at 04:00."));
  it("after midnight says which day it counts for", () =>
    expect(nowLine(ist("2026-10-11T01:12:00"))).toBe(
      "NOW: Sunday 2026-10-11 01:12 Asia/Kolkata. A day ends at 04:00, so this still counts as Saturday 2026-10-10.",
    ));
});

describe("ago", () => {
  const now = new Date("2026-10-11T16:00:00Z");                         // 21:30 in Kolkata
  it("counts minutes, then hours within the local day, then days", () => {
    expect(ago("2026-10-11T15:59:30Z", now)).toBe("just now");
    expect(ago("2026-10-11T15:40:00Z", now)).toBe("20 min ago");
    expect(ago("2026-10-11T00:00:00Z", now)).toBe("16 h ago");          // 05:30 local: the same day
    expect(ago("2026-10-10T22:00:00Z", now)).toBe("yesterday");          // 03:30 local: still the 10th (04:00 boundary)
    expect(ago("2026-10-07T10:00:00Z", now)).toBe("4 days ago");
  });
});

describe("zonedTime in other zones", () => {
  it("reads a wall-clock time in a named zone", () => {
    expect(zonedTime("2026-10-14", 9, 0, "America/New_York").toISOString()).toBe("2026-10-14T13:00:00.000Z");   // EDT
    expect(zonedTime("2026-11-02", 9, 0, "America/New_York").toISOString()).toBe("2026-11-02T14:00:00.000Z");   // EST
  });
  it("lands right on a daylight-saving switch day", () => {
    // 03:30 on 8 March is after the 02:00 → 03:00 jump, so EDT (UTC-4); one pass would give 04:30 EDT.
    expect(zonedTime("2026-03-08", 3, 30, "America/New_York").toISOString()).toBe("2026-03-08T07:30:00.000Z");
  });
  it("treats an unknown zone as the app's zone", () => {
    expect(zonedTime("2026-10-14", 9, 0, "Mars/Olympus").toISOString()).toBe(zonedTime("2026-10-14", 9, 0).toISOString());
  });
});

describe("clock12", () => {
  it("says a 24-hour time the 12-hour way, and leaves anything else alone", () => {
    expect(["00:00", "00:05", "09:30", "11:00", "12:00", "12:45", "16:00", "23:59"].map(clock12))
      .toEqual(["12 am", "12:05 am", "9:30 am", "11 am", "12 pm", "12:45 pm", "4 pm", "11:59 pm"]);
    expect(clock12("")).toBe("");
    expect(clock12("soon")).toBe("soon");
  });
});

describe("longDay and inDays", () => {
  it("names the day in full", () => expect(longDay("2026-10-13")).toBe("Tuesday 13 October"));
  it("counts down", () => {
    expect(inDays("2026-10-13", "2026-10-13")).toBe("today");
    expect(inDays("2026-10-14", "2026-10-13")).toBe("tomorrow");
    expect(inDays("2026-10-16", "2026-10-13")).toBe("in 3 days");
    expect(inDays("2026-10-12", "2026-10-13")).toBeNull();
  });
});

describe("weekdayThe", () => {
  it("names a day by its weekday and date", () => {
    expect(["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-11", "2026-10-12", "2026-10-13", "2026-10-16", "2026-10-21", "2026-10-22", "2026-10-23", "2026-10-31"].map(weekdayThe)).toEqual([
      "Thursday the 1st", "Friday the 2nd", "Saturday the 3rd", "Sunday the 11th", "Monday the 12th", "Tuesday the 13th", "Friday the 16th",
      "Wednesday the 21st", "Thursday the 22nd", "Friday the 23rd", "Saturday the 31st",
    ]);
  });
});
