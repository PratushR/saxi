import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ownerOf, parseIcs } from "./ics";

// fixtures/google.ics: shaped like Google Calendar's export (a VTIMEZONE, a weekly series with a skipped and a moved
// occurrence, an invite with attendees, a declined event, an all-day trip, a zone the file only names, a floating
// time, a cancelled event).
const ics = readFileSync(join(__dirname, "fixtures", "google.ics"), "utf8");
const from = new Date("2026-10-12T22:30:00Z");            // Tue 13 Oct, 04:00 IST
const to = new Date(from.getTime() + 30 * 86_400_000);
const { name, events } = parseIcs(ics, from, to);
const titled = (t: string) => events.filter((e) => e.title === t);

describe("parseIcs", () => {
  it("reads the calendar's name", () => expect(name).toBe("pat@example.com"));

  it("expands a weekly series inside the window, skipping EXDATEs and applying a moved occurrence", () => {
    const standups = events.filter((e) => e.id.startsWith("standup@google.com"));
    expect(standups.map((e) => e.starts_at)).toEqual([
      "2026-10-19T05:30:00.000Z",                         // Mon 19 Oct, moved from 10:00 to 11:00 IST
      "2026-10-21T04:30:00.000Z", "2026-10-26T04:30:00.000Z", "2026-10-28T04:30:00.000Z",
      "2026-11-02T04:30:00.000Z", "2026-11-04T04:30:00.000Z", "2026-11-09T04:30:00.000Z", "2026-11-11T04:30:00.000Z",
    ]);
    expect(standups[0].title).toBe("Standup (moved)");
    expect(standups.some((e) => e.starts_at.startsWith("2026-10-14"))).toBe(false);   // EXDATE
    expect(new Set(standups.map((e) => e.id)).size).toBe(standups.length);            // each occurrence has its own id
  });

  it("keeps an invite's time and place", () => {
    expect(titled("Call with Northwind client")).toEqual([{
      id: "client-call@google.com", title: "Call with Northwind client", starts_at: "2026-10-15T09:00:00.000Z",
      ends_at: "2026-10-15T10:00:00.000Z", all_day: false, location: "Google Meet",
    }]);
  });

  it("leaves out declined and cancelled events", () => {
    expect(titled("Declined thing")).toEqual([]);
    expect(titled("Cancelled meeting")).toEqual([]);
  });

  it("runs an all-day event from its first day's 04:00 to the 04:00 after its last", () => {
    expect(titled("Diwali trip")[0]).toMatchObject({
      all_day: true, starts_at: "2026-10-19T22:30:00.000Z", ends_at: "2026-10-21T22:30:00.000Z",
    });
  });

  it("reads a zone the file only names, and a floating time in the app's zone", () => {
    expect(titled("US client sync")[0].starts_at).toBe("2026-10-14T13:00:00.000Z");   // 09:00 New York, EDT
    expect(titled("Floating gym")[0].starts_at).toBe("2026-10-17T02:30:00.000Z");     // 08:00 IST
  });

  it("drops what ended before the window and sorts by start", () => {
    expect(events.every((e) => new Date(e.ends_at) > from && new Date(e.starts_at) < to)).toBe(true);
    expect(events.map((e) => e.starts_at)).toEqual([...events.map((e) => e.starts_at)].sort());
  });
});

describe("ownerOf", () => {
  it("reads the email from a Google secret address", () => {
    expect(ownerOf("https://calendar.google.com/calendar/ical/pat.example%40gmail.com/private-abc123/basic.ics"))
      .toBe("pat.example@gmail.com");
  });
  it("is null for other links", () => expect(ownerOf("https://example.com/feed.ics")).toBeNull());
});
