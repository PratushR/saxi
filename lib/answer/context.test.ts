import { describe, expect, it } from "vitest";
import { onlyAsked } from "./answer";
import { agenda, buildAnswerMessage, timeTotals, type AnswerData } from "./context";

const data: AnswerData = {
  now: new Date("2026-10-10T21:40:00+05:30"),              // Saturday; the week began Monday 5 Oct
  tasks: [
    { title: "Send demo video", list: "Northwind GTM pipeline", due: "2026-10-16", time: "", starred: true, kind: "commitment", committed_to: "client", times_pushed: 0 },
    { title: "Buy a lamp", list: "", due: "", time: "", starred: false, kind: "task", committed_to: "", times_pushed: 2 },
  ],
  picks: [{ day: "2026-10-11", title: "Deploy scoring step" }],
  events: [{ day: "2026-10-09", type: "done", text: "Fixed rounding bug", project: "RDC invoicing" }],
  summaries: [],
  time: [
    { day: "2026-10-10", project: "Northwind", seconds: 3600 },
    { day: "2026-10-06", project: "Northwind", seconds: 5400 },
    { day: "2026-10-06", project: "Sakshi", seconds: 1800 },
    { day: "2026-10-01", project: "Northwind", seconds: 7200 },   // last week
    { day: "2026-09-01", project: "Northwind", seconds: 9000 },   // outside 30 days
  ],
  notes: [{ title: "Groceries", topic: "", text: "- [x] milk\n- [ ] eggs", archived: false, edited: "2026-10-09" }],
  topics: [{ name: "Office search", kind: "topic", notes: 3, summary: "**Open**\n- Who signs the lease" }, { name: "Empty", kind: "topic", notes: 1, summary: "" }],
  meetings: [
    { day: "2026-10-12", start: "11:00", end: "11:30", title: "Call with Northwind client", all_day: false, location: "Google Meet" },
    { day: "2026-10-20", start: "", end: "", title: "Family trip", all_day: true, location: "" },
  ],
};

describe("timeTotals", () => {
  it("adds up today, this week from Monday, last week and 30 days, per project and overall", () => {
    expect(timeTotals(data.time, "2026-10-10")).toEqual([
      "All projects: today 1h 00m · this week 3h 00m · last week 2h 00m · last 30 days 5h 00m",
      "Northwind: today 1h 00m · this week 2h 30m · last week 2h 00m · last 30 days 4h 30m",
      "Sakshi: today none · this week 30m · last week none · last 30 days 30m",
    ]);
  });
});

describe("buildAnswerMessage", () => {
  const msg = buildAnswerMessage(data, "What's due Friday?");

  it("lists tasks with only the fields that are set", () => {
    expect(msg).toContain('{"title":"Buy a lamp","times_moved":2}');
    expect(msg).toContain('"promised_to":"client"');
  });

  it("names today's and tomorrow's picks, and says when none are set", () => {
    expect(msg).toContain([
      "2026-10-09 Fri (yesterday)",
      "2026-10-10 Sat (today): nothing on Saturday the 10th",
      "2026-10-11 Sun (tomorrow): tasks picked for Sunday the 11th: Deploy scoring step",
      "2026-10-12 Mon: meetings on Monday the 12th: 11 am to 11:30 am Call with Northwind client",
      "2026-10-13 Tue: nothing on Tuesday the 13th",
      "2026-10-14 Wed: nothing on Wednesday the 14th",
      "2026-10-15 Thu: nothing on Thursday the 15th",
      "2026-10-16 Fri: tasks due on Friday the 16th: Send demo video (promised to client)",
      "2026-10-17 Sat: nothing on Saturday the 17th",
    ].join("\n"));
  });

  it("carries the timeline, time per day, notes and the transcript", () => {
    expect(msg).toContain("2026-10-09 done: Fixed rounding bug · RDC invoicing");
    expect(msg).toContain("2026-10-06 Tue: 2h 00m (Northwind 1h 30m, Sakshi 30m)");
    expect(msg).toContain('"text":"- [x] milk\\n- [ ] eggs"');
    expect(msg).toContain('TOPIC SUMMARIES (written by their librarian from their notes): [{"name":"Office search","notes":3,"summary":"**Open**\\n- Who signs the lease"}]');
    expect(msg).toMatch(/TRANSCRIPT:\n"""\nWhat's due Friday\?\n"""$/);
  });

  it("names a picked task that is also due that day once, with the picks; past days stay bare", () => {
    const lines = agenda({ ...data, picks: [{ day: "2026-10-16", title: "Send demo video" }, { day: "2026-10-16", title: "Buy a lamp" }] }, "2026-10-16").split("\n");
    expect(lines.find((l) => l.startsWith("2026-10-16"))).toBe("2026-10-16 Fri (today): tasks picked for Friday the 16th: Send demo video (due that day); Buy a lamp");
    expect(lines.find((l) => l.startsWith("2026-10-12"))).toBe("2026-10-12 Mon");                 // a past day stays bare
  });

  it("names the open tasks whose date has passed, worked out here and not by the model", () => {
    expect(msg).toContain("OPEN TASKS PAST THEIR DATE (0): none\n");
    expect(buildAnswerMessage({ ...data, now: new Date("2026-10-18T10:00:00+05:30") }, "hi")).toContain("OPEN TASKS PAST THEIR DATE (1): Send demo video (was due 2026-10-16 Fri)\n");
    expect(buildAnswerMessage({ ...data, now: new Date("2026-10-16T23:00:00+05:30") }, "hi")).toContain("OPEN TASKS PAST THEIR DATE (0): none\n");   // due today isn't past
  });

  it("lists the calendar's meetings by day and time, and says when there are none", () => {
    expect(msg).toContain("MEETINGS FROM THEIR CALENDAR, TODAY AND THE NEXT 14 DAYS:\n2026-10-12 Mon 11 am to 11:30 am: Call with Northwind client (Google Meet)\n2026-10-20 Tue all day: Family trip\n");
    expect(buildAnswerMessage({ ...data, meetings: [] }, "hi")).toContain("(none, or their calendar isn't connected)");
  });
});

describe("onlyAsked", () => {
  it("needs an answer, only questions and no changes", () => {
    expect(onlyAsked({ answer: "One thing.", only_questions: true }, 0)).toBe(true);
    expect(onlyAsked({ answer: "One thing.", only_questions: true }, 1)).toBe(false);
    expect(onlyAsked({ answer: "One thing.", only_questions: false }, 0)).toBe(false);
    expect(onlyAsked({ answer: "", only_questions: true }, 0)).toBe(false);
    expect(onlyAsked(undefined, 0)).toBe(false);
  });
});
