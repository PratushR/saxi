import { describe, expect, it } from "vitest";
import { askTonight, isPiece, isWon, nextPiece, nextWeekday, nextWorkday, orderOf, sameThing, stepOf, stepOn, toldDone, type Piece } from "./order";

const piece = (o: Partial<Piece>): Piece => ({
  id: o.title ?? "x", title: "x", notes: null, project_id: "videos", parent_id: null, kind: "task", status: "open",
  due_date: null, repeat: null, started_at: "2027-01-01T10:00:00Z", ...o,
});
const order = piece({ id: "order", title: "1 long video and 3 shorts", kind: "goal", repeat: { every: 1, unit: "week" }, due_date: "2027-02-05" });   // a Friday

describe("the order", () => {
  it("is the open weekly goal with a project, the one due first", () => {
    const next = { ...order, id: "next week", due_date: "2027-02-12" };
    expect(orderOf([next, order, piece({})])?.id).toBe("order");
    expect(orderOf([{ ...order, status: "done" }, { ...order, project_id: null }, { ...order, repeat: null }, { ...order, kind: "task" }])).toBeNull();
  });
  it("of two due on one day it is always the same one, however the rows arrive", () => {
    const calls = { ...order, id: "calls", title: "Five client calls", project_id: "northwind" };
    expect([orderOf([order, calls])?.id, orderOf([calls, order])?.id]).toEqual(["order", "order"]);
  });
  it("is won once this week's is ticked: the open one lies after Sunday", () => {
    expect(isWon({ due_date: "2027-02-12" }, "2027-02-04")).toBe(true);       // ticked on Thursday
    expect(isWon({ due_date: "2027-02-12" }, "2027-02-07")).toBe(true);       // still Sunday of that week
    expect(isWon({ due_date: "2027-02-12" }, "2027-02-08")).toBe(false);      // Monday: it is back by itself
    expect(isWon({ due_date: "2027-01-29" }, "2027-02-03")).toBe(false);      // last week's, never ticked, still counts
  });
  it("the next weekday skips the weekend", () => {
    expect(["2027-02-03", "2027-02-05", "2027-02-06", "2027-02-07"].map(nextWeekday)).toEqual(["2027-02-04", "2027-02-08", "2027-02-08", "2027-02-08"]);
    expect([nextWorkday("2027-02-03", []), nextWorkday("2027-02-04", [5]), nextWorkday("2027-02-04", [5, 1])]).toEqual(["2027-02-04", "2027-02-08", "2027-02-09"]);
    expect(nextWorkday("2027-02-04", [0, 1, 2, 3, 4, 5, 6])).toMatch(/^2027-02/);                                     // every day off: it still ends
  });
  it("what debriefs waiting for Apply say is done or let go", () =>
    expect([...toldDone([{ extraction: null }, { extraction: { ops: [{ op: "complete_item", item_id: "a" }, { op: "drop_item", item_id: "b" }, { op: "plan_today", item_id: "c" }] } }])]).toEqual(["a", "b"]));
});

describe("the next piece", () => {
  const two = piece({ title: "Record video 2", started_at: "2027-01-20T10:00:00Z" });
  const shorts = piece({ title: "Record the three shorts", started_at: "2027-01-10T10:00:00Z" });
  const dated = piece({ title: "Record video 3", due_date: "2027-02-09", started_at: "2027-01-25T10:00:00Z" });
  const client = piece({ title: "Send the invoice", project_id: "northwind", due_date: "2027-02-03" });
  const all = [order, two, shorts, dated, client, piece({ title: "a step", parent_id: "Record video 2", due_date: "2027-01-28" })];
  const row = (day: string, item_id: string, rank = 1) => ({ day, rank, item_id });
  const next = (tasks: Piece[], picks = [] as ReturnType<typeof row>[], day = "2027-02-03") => nextPiece(tasks, order, picks, day)?.title ?? null;

  it("is that day's pick in the order's project, whatever else is picked", () =>
    expect(next(all, [row("2027-02-03", "Send the invoice"), row("2027-02-03", "Record video 2", 2)])).toBe("Record video 2"));
  it("is the whole piece when they picked a step of it", () => expect(next(all, [row("2027-02-03", "a step")])).toBe("Record video 2"));
  it("without a pick that day, the last one picked that is still open; a later day's pick doesn't count yet", () => {
    const picks = [row("2027-02-01", "Record the three shorts"), row("2027-01-29", "Record video 2"), row("2027-02-04", "Record video 3")];
    expect(next(all, picks)).toBe("Record the three shorts");
    expect(next(all, picks, "2027-02-04")).toBe("Record video 3");
  });
  it("never picked: the soonest dated, then the oldest; one with a later day waits for it while another is free", () => {
    expect(next(all)).toBe("Record the three shorts");                         // video 3 is for Tuesday
    expect(next(all, [], "2027-02-09")).toBe("Record video 3");
    expect(next([order, two, { ...dated, due_date: "2027-02-01" }])).toBe("Record video 3");
    expect(next(all, [row("2027-02-02", "Record video 3")])).toBe("Record the three shorts");   // picked for yesterday, then "I'll do it Tuesday instead"
    expect(next([order, dated])).toBe("Record video 3");                       // nothing else is free
  });
  it("of two made at the same moment it is always the same one, however the rows arrive", () => {
    const both = ["Publish video 2", "Publish the three shorts"].map((title) => piece({ title, due_date: "2027-02-03" }));
    expect(next([order, ...both])).toBe(next([order, ...both.reverse()]));
  });
  it("is only ever a recording or a publishing, whatever they picked: the rest is Claude's or no video", () => {
    const rest = ["Flesh out the video 2 outline", "Review and practice the scripts", "Edit the three videos", "Read the notes on niches", "Buy a microphone", "Work on content"]
      .map((title) => piece({ title, due_date: "2027-02-01", started_at: "2026-12-01T10:00:00Z" }));
    expect(next([order, ...rest], rest.map((t) => row("2027-02-03", t.title)))).toBeNull();
    expect(next([order, ...rest, two], rest.map((t) => row("2027-02-03", t.title)))).toBe("Record video 2");
    expect(["Shoot the intro", "Re-record the shorts", "Record, edit and publish video 4", "Watch and publish video 1", "Edit and schedule the shorts"].every(isPiece)).toBe(true);
  });
  it("publishing waits for its own recording, then comes before the next one", () => {
    const out = piece({ title: "Edit and publish video 2", started_at: two.started_at });       // made together
    expect(next([order, two, out, shorts], [row("2027-02-02", "Record video 2")])).toBe("Record video 2");
    expect(next([order, out, shorts], [row("2027-02-02", "Record the three shorts")])).toBe("Edit and publish video 2");
  });
  it("publishing never waits for a later recording of the same name, this week's shorts; said in one go, the two belong together", () => {
    const again = piece({ title: "Record the three shorts", started_at: "2027-02-01T10:00:00Z" });
    const out = (started_at: string) => next([order, again, piece({ title: "Publish the three shorts", started_at })]);
    expect(out("2027-01-28T10:00:00Z")).toBe("Publish the three shorts");
    expect([out(again.started_at), out("2027-02-01T09:59:59.874Z")]).toEqual(["Record the three shorts", "Record the three shorts"]);   // the add box writes the last one first
  });
  it("the next video, a name for now, is no other video", () => {
    const later = { started_at: "2027-02-01T10:00:00Z" };
    expect(next([order, two, piece({ title: "Publish the next video", ...later })])).toBe("Publish the next video");
    expect(next([order, piece({ title: "Record the next video" }), piece({ title: "Publish video 2", ...later })])).toBe("Publish video 2");
  });
  it("publishing waits for its day (the edit takes one), unless it is picked", () => {
    const out = piece({ title: "Publish video 2", due_date: "2027-02-05" });
    expect(next([order, out, shorts])).toBe("Record the three shorts");
    expect(next([order, out, shorts], [], "2027-02-05")).toBe("Publish video 2");
    expect(next([order, out, shorts], [row("2027-02-03", "Publish video 2")])).toBe("Publish video 2");
  });
  it("knows a video by its words, not by the ones every video has", () => {
    expect(sameThing("Record the next three scripted videos", "Publish the three videos")).toBe(true);
    expect(sameThing("Record video 3 off the cuff", "Edit and publish video 3")).toBe(true);
    expect(sameThing("Record video 3", "Publish video 2")).toBe(false);
    expect(sameThing("Record the three shorts", "Publish the three videos")).toBe(false);
    expect(sameThing("Record 3 shorts", "Publish the three shorts")).toBe(true);          // as he dictates it
    expect(sameThing("Record the two lists video", "Publish video 2")).toBe(false);
    expect(sameThing("Record the next video", "Publish the next video")).toBe(true);
  });
});

describe("the step of a day", () => {
  it("with nothing left to record is the next video's points, so a clean list never falls silent", () =>
    expect(stepOn([order, piece({ title: "Read the notes on niches" })], order, [], "2027-02-03")).toMatchObject({ id: "", kind: "say", words: "Say the points of the next video" }));
  it("is nothing while what they recorded waits for its edit, and then to publish it", () => {
    const out = piece({ title: "Publish video 2", due_date: "2027-02-05" });
    expect(stepOn([order, out], order, [], "2027-02-04")).toBeNull();
    expect(stepOn([order, out], order, [], "2027-02-05")).toMatchObject({ kind: "publish", words: "Publish video 2" });
  });
  it("is the next video when the publishing is days away, and on a Friday nothing when it is Monday's", () => {
    const out = (due_date: string) => piece({ title: "Publish video 2", due_date });
    expect(stepOn([order, out("2027-02-05")], order, [], "2027-02-02")).toMatchObject({ id: "", kind: "say" });       // Tuesday, for Friday
    expect(stepOn([order, out("2027-02-08")], order, [], "2027-02-05")).toBeNull();
  });
});

describe("the step in words", () => {
  it("no details: say the points, and tonight Saxi asks for them", () => {
    const s = stepOf(piece({ title: "Record video 2." }));
    expect(s).toMatchObject({ kind: "say", words: "Say the points of video 2", line: null });
    expect(askTonight(s, false)).toBe("What are the points of video 2? Say them from your head.");
    expect(askTonight(s, true)).toBeNull();                                    // unwell: nothing
  });
  it("details: record it, with the first point as the first line, and nothing to ask", () => {
    const s = stepOf(piece({ title: "Record video 2", notes: "\n1. Why your first tool is a calendar\n2. The second point" }));
    expect(s).toMatchObject({ kind: "record", words: "Record video 2", line: "Why your first tool is a calendar" });
    expect(askTonight(s, false)).toBeNull();
  });
  it("a script counts as ready and is never read out as a first line, and never sent to be read first", () => {
    expect(stepOf(piece({ title: "Record the next scripted video" }))).toMatchObject({ kind: "record", line: null });
    expect(stepOf(piece({ title: "Record video 2", notes: "Script: in the note “Video 2”" }))).toMatchObject({ kind: "record", line: null });
    expect(stepOf(piece({ title: "Record video 2", notes: "word ".repeat(60) }))).toMatchObject({ kind: "record", line: null });
  });
  it("publishing is one step, whatever the details say; its edit is Claude's", () => {
    expect(stepOf(piece({ title: "Publish video 2", notes: "the first point" }))).toMatchObject({ kind: "publish", words: "Publish video 2", line: null });
    expect(stepOf(piece({ title: "Edit and publish video 2" })).words).toBe("Publish video 2");
    expect(askTonight(null, false)).toBeNull();
  });
  it("leaves out the weekday it was once said for, and every verb of a recording", () => {
    expect(stepOf(piece({ title: "Record three videos on Monday" })).words).toBe("Say the points of three videos");
    expect(stepOf(piece({ title: "Record, edit and publish video 4" })).words).toBe("Say the points of video 4");
    expect(stepOf(piece({ title: "Record, edit and publish video 4", notes: "1. the hook" })).words).toBe("Record video 4");   // the edit is Claude's
  });
});
