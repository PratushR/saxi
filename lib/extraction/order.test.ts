import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { loadAnswerData } from "@/lib/answer/load";
import type { Piece } from "@/lib/order";
import { loadContext } from "@/lib/pipeline/process-entry";
import { buildUserMessage, type ExtractionContext } from "./context";
import { loadOrder, orderContext, pickText, sayTonight } from "./order";
import type { Op } from "./schema";

const VIDEO = "00000000-0000-4000-9000-000000000021";
const SHORTS = "00000000-0000-4000-9000-000000000022";
const CALL = "00000000-0000-4000-9000-000000000023";
const OUT = "00000000-0000-4000-9000-000000000024";
const ORDER = "00000000-0000-4000-9000-000000000020";
const PROJECT = "00000000-0000-4000-8000-000000000009";
const CLIENT = "00000000-0000-4000-8000-000000000001";
const item = (id: string, title: string, project: string) => ({ id, title, project, due: "", kind: "task", committed_to: "", times_pushed: 0 });
const ctx: ExtractionContext = {
  now: new Date("2027-02-03T21:40:00+05:30"),                 // a Wednesday evening
  kind: "debrief",
  projects: [
    { id: PROJECT, name: "Videos", aliases: ["YouTube"], description: null },
    { id: CLIENT, name: "Northwind GTM pipeline", aliases: ["Northwind"], description: null },
  ],
  openItems: [item(VIDEO, "Record video 2", "Videos")],
  notes: [],
  recentSummaries: [],
};
const order: NonNullable<ExtractionContext["order"]> = {
  id: ORDER, title: "1 long video and 3 shorts", project: "Videos", project_id: PROJECT, day: "2027-02-04", evening: true,
  piece: { id: VIDEO, title: "Record video 2", ready: false }, rest: [{ id: SHORTS, title: "Record the three shorts", ready: true }],
};
const withOrder: ExtractionContext = {
  ...ctx, order,
  openItems: [...ctx.openItems, item(SHORTS, "Record the three shorts", "Videos"), item(CALL, "Send Sam the demo video", "Northwind GTM pipeline")],
};
const op = (o: Partial<Op>): Op => ({
  op: "plan_today", item_id: "", note_id: "", project_id: "", new_project_name: "", kind: "none", title: "", text: "",
  due_date: "", occurred_on: "", committed_to: "", why: "", reopen_if: "", confidence: "high", evidence: "", ...o,
});
const POINTS = "What are the points of video 2? Say them from your head.";
const NEXT = "What are the points of the next video? Say them from your head.";
/** Nothing of theirs is left there: no piece, no open recording or publishing. */
const nothing: ExtractionContext = { ...ctx, order: { ...order, piece: null, rest: [], empty: true }, openItems: [item("outline", "Flesh out the video 3 outline", "Videos"), withOrder.openItems[2]] };
const round = (said: string, asked = POINTS) => `Did a thing.\n\nSaxi asked: ${asked}\nThey answered: ${said}`;
const pick = op({ item_id: VIDEO, title: "Record video 2", occurred_on: "2027-02-04" });

describe("without an order", () => {
  it("the model reads exactly what it read before there were orders, byte for byte", () => {
    expect(buildUserMessage(ctx, " Did a thing. ")).toBe([
      "NOW: Wednesday 2027-02-03 21:40 Asia/Kolkata. A day ends at 04:00.",
      "ENTRY KIND: debrief",
      "CALENDAR (resolve every relative date against this list):",
      "2027-01-27 Wed", "2027-01-28 Thu", "2027-01-29 Fri", "2027-01-30 Sat", "2027-01-31 Sun", "2027-02-01 Mon",
      "2027-02-02 Tue (yesterday)", "2027-02-03 Wed (today)", "2027-02-04 Thu (tomorrow)", "2027-02-05 Fri", "2027-02-06 Sat",
      "2027-02-07 Sun", "2027-02-08 Mon", "2027-02-09 Tue", "2027-02-10 Wed", "2027-02-11 Thu", "2027-02-12 Fri", "2027-02-13 Sat",
      "2027-02-14 Sun", "2027-02-15 Mon", "2027-02-16 Tue", "2027-02-17 Wed",
      `ACTIVE PROJECTS: [{"id":"${PROJECT}","name":"Videos","aliases":["YouTube"],"description":null},{"id":"${CLIENT}","name":"Northwind GTM pipeline","aliases":["Northwind"],"description":null}]`,
      `OPEN ITEMS (max 150, most recently touched first): [{"id":"${VIDEO}","title":"Record video 2","project":"Videos","due":"","kind":"task","committed_to":"","times_pushed":0}]`,
      "NOTES (max 200, most recently edited first; text is the start of each note): []",
      "SAXI'S BRIEF (a living page about the user, written from their data; facts in the data below win over it):",
      "(none yet)",
      "RECENT SUMMARIES:",
      "(none yet)",
      "SINCE THE LAST DEBRIEF: (nothing recorded)",
      'TRANSCRIPT:\n"""\nDid a thing.\n"""',
    ].join("\n"));
  });

  it("no pick carries a text or a why, and words that stood in for the title become it", () => {
    const picks = [op({ ...pick, text: "x", why: "y" }), op({ title: "Call the bank", text: "x" }), op({ text: "Call Sam" })];
    expect(pickText(picks, ctx).map((o) => [o.title, o.text, o.why])).toEqual([["Record video 2", "", ""], ["Call the bank", "", ""], ["Call Sam", "", ""]]);
    expect(pickText([op({ op: "create_note", text: "x", why: "y" })], ctx)[0]).toMatchObject({ text: "x", why: "y" });
  });

  it("questions and cards stay as the model gave them", () => {
    const x = { ops: [op({})], questions: ["Should recording video 2 move to Monday?"], energy: 0 };
    expect(sayTonight(x, ctx, round("First, the calendar."))).toBe(x);
  });
});

describe("the line about the order", () => {
  it("is the only thing it adds, on one line before the transcript", () => {
    const lines = buildUserMessage(withOrder, "hi").split("\n");
    const at = lines.findIndex((l) => l.startsWith("THE ORDER"));
    expect(lines.filter((_, i) => i !== at).join("\n")).toBe(buildUserMessage({ ...withOrder, order: undefined }, "hi"));
    expect(lines[at + 1]).toBe("TRANSCRIPT:");
    expect(lines[at]).toContain(`"Record video 2" (item_id ${VIDEO}; its points aren't said yet). Add plan_today with its item_id and occurred_on 2027-02-04 (Thursday)`);
    expect(lines[at]).toContain(`do that with "Record the three shorts" (item_id ${SHORTS}; ready) instead`);
  });
  it("asks for no pick on a quick capture, in a review, or in a week that is won", () => {
    for (const c of [{ ...withOrder, kind: "quick" as const }, { ...withOrder, kind: "review" as const }, { ...withOrder, order: { ...order, piece: null, rest: [], won: true } }]) {
      expect(buildUserMessage(c, "hi")).toContain("THE ORDER");
      expect(buildUserMessage(c, "hi")).not.toContain("Add plan_today");
    }
  });
  it("with nothing planned says so, and the next video they name becomes a recording with a pick; no pick is asked for by itself", () => {
    const said = buildUserMessage(nothing, "hi");
    expect(said).toContain('No piece is planned yet. The next video they name becomes create_item "Record <its name>" in that project, with a plan_today of that title for 2027-02-04 (Thursday) unless they give it another day. When they say only its points, name it after them; never ask for its name.');
    expect(said).not.toContain("Add plan_today");
    expect(buildUserMessage({ ...nothing, kind: "quick" }, "hi")).not.toContain("No piece is planned");
    expect(buildUserMessage(withOrder, "hi")).not.toContain("No piece is planned");
  });
  it("leaves the publishing of what they recorded to the code, unless they name the day", () =>
    expect(buildUserMessage(withOrder, "hi")).toContain("When they have recorded a piece, its publishing gets a day by itself, after Claude's edit: no task, date or pick for that unless they name the day."));
  it("gives the order's own id for one thing, all of it is out, and not in a week that is won: it would be the next week's", () => {
    expect(buildUserMessage(withOrder, "hi")).toContain(`every piece of it published, add complete_item with item_id ${ORDER} and no plan_today in that project`);
    expect(buildUserMessage({ ...withOrder, order: { ...order, won: true } }, "hi")).not.toContain(ORDER);
  });
});

describe("what the order is, seen from the moment they talk", () => {
  const task = (o: Partial<Piece>): Piece => ({
    id: o.title ?? "x", title: "x", notes: null, project_id: PROJECT, parent_id: null, kind: "task", status: "open", due_date: null, repeat: null, started_at: "2027-01-01T10:00:00Z", ...o,
  });
  const goal = task({ id: "goal", title: "1 long video and 3 shorts", kind: "goal", repeat: { every: 1, unit: "week" }, due_date: "2027-02-05" });
  const tasks = [goal, task({ title: "Record video 2" }), task({ title: "Record the three shorts", notes: "1. One", started_at: "2027-01-02T10:00:00Z" })];
  const at = (time: string, g = goal, list = tasks) =>
    orderContext({ goal: g, tasks: list, picks: [{ day: "2027-02-02", rank: 1, item_id: "Record the three shorts" }] }, "Videos", new Date(`${time}+05:30`));

  it("is for today until 17:00 on a weekday, then for the next weekday; the night belongs to the evening, and a weekend is one long evening", () => {
    expect(["2027-02-03T09:00:00", "2027-02-03T16:59:00", "2027-02-03T17:00:00", "2027-02-04T01:00:00", "2027-02-05T21:00:00", "2027-02-06T10:00:00", "2027-02-07T20:00:00"]
      .map((t) => [at(t)?.day, at(t)?.evening])).toEqual([
      ["2027-02-03", false], ["2027-02-03", false], ["2027-02-04", true], ["2027-02-04", true], ["2027-02-08", true], ["2027-02-08", true], ["2027-02-08", true],
    ]);
  });
  it("names the next piece and the ones after it, and whether their points are there", () => {
    expect(at("2027-02-03T21:00:00")).toMatchObject({
      id: "goal", title: "1 long video and 3 shorts", project: "Videos", project_id: PROJECT, won: false, empty: false,
      piece: { title: "Record the three shorts", ready: true }, rest: [{ title: "Record video 2", ready: false }], picked: [],
    });
    const call = task({ id: "call", title: "Call Sam", project_id: CLIENT });
    const picks = [{ day: "2027-02-04", rank: 2, item_id: "call" }, { day: "2027-02-04", rank: 1, item_id: "Record video 2" }, { day: "2027-02-03", rank: 1, item_id: "call" }];
    expect(orderContext({ goal, tasks: [...tasks, call], picks }, "Videos", ctx.now)?.picked)
      .toEqual(["call", "Record video 2"]);
  });
  it("knows what they recorded and ticked in Tasks today, unless that is out already", () => {
    const done = [["Record video 4"], ["Record video 5"], ["Publish video 5"], ["Outline video 6"], ["Record the demo", CLIENT]].map(([title, project_id = PROJECT]) => ({ title, project_id, started_at: "2027-02-01T10:00:00Z" }));
    expect(orderContext({ goal, tasks, picks: [], done }, "Videos", ctx.now)?.recorded).toEqual(["Record video 4"]);
  });
  it("keeps last week's publishing apart from this week's recording of the same name", () => {
    const old = task({ id: "old", title: "Publish the three shorts", due_date: "2027-01-29", started_at: "2027-01-25T10:00:00Z" });
    const now = task({ id: "now", title: "Record the three shorts", started_at: "2027-02-01T10:00:00Z" });
    expect(at("2027-02-02T21:00:00", goal, [goal, old, now])).toMatchObject({ others: ["old"], piece: { id: "old" }, rest: [{ id: "now" }] });
    expect(orderContext({ goal, tasks: [goal, old], picks: [], done: [now] }, "Videos", ctx.now)).toMatchObject({ others: ["old"], recorded: ["Record the three shorts"] });
    expect(at("2027-02-02T21:00:00", goal, [goal, { ...old, started_at: now.started_at }, now])).toMatchObject({ others: [], piece: { id: "now" }, rest: [] });
  });
  it("skips a day off; and on a Monday last week's order is the one that can be out", () => {
    const thursday = (off: number[]) => orderContext({ goal, tasks, picks: [], off }, "Videos", new Date("2027-02-04T21:00:00+05:30"))?.day;
    expect([thursday([]), thursday([5])]).toEqual(["2027-02-05", "2027-02-08"]);
    const open = { ...goal, due_date: "2027-01-29" };
    expect([at("2027-02-01T21:00:00", open)?.late, at("2027-02-02T21:00:00", open)?.late, at("2027-02-01T21:00:00")?.late]).toEqual([true, false, false]);
  });
  it("has no piece once the week is won, on its Friday, Saturday and Sunday too; on Monday it is back", () => {
    const next = { ...goal, due_date: "2027-02-12" };
    for (const t of ["2027-02-03T21:00:00", "2027-02-05T21:00:00", "2027-02-06T11:00:00", "2027-02-07T21:00:00"]) {
      expect(at(t, next), t).toMatchObject({ won: true, piece: null, rest: [], empty: false });
      expect(at(t, next, [next]), t).toMatchObject({ won: true, empty: false });
    }
    expect(at("2027-02-08T21:00:00", next)).toMatchObject({ won: false, piece: { title: "Record the three shorts" } });
  });
  it("is empty with nothing left to record; while something waits to be published it isn't", () => {
    const outline = task({ title: "Flesh out the video 3 outline" });
    expect(at("2027-02-03T21:00:00", goal, [goal, outline])).toMatchObject({ piece: null, rest: [], empty: true });
    expect(at("2027-02-03T21:00:00", goal, [goal, outline, task({ title: "Publish video 1", due_date: "2027-02-05" })])).toMatchObject({ piece: null, empty: false });
  });
  it("what they record next isn't there to publish the day after: its publishing leaves with it, another video's stays", () => {
    const list = [goal, task({ title: "Record video 2" }), task({ title: "Edit and publish video 2" }), task({ title: "Record the three shorts" }), task({ title: "Publish the shorts" }), task({ title: "Record video 3" })];
    const titles = (o: ReturnType<typeof at>) => [o?.piece, ...(o?.rest ?? [])].map((p) => p?.title);
    expect(titles(at("2027-02-03T21:00:00", goal, list))).toEqual(["Record the three shorts", "Record video 2", "Record video 3"]);
    expect(titles(at("2027-02-03T21:00:00", goal, [...list, task({ title: "Publish video 1" })])))
      .toEqual(["Publish video 1", "Record the three shorts", "Record video 2", "Record video 3"]);
  });
  it("is none when its project isn't active", () => expect(orderContext({ goal, tasks, picks: [] }, undefined, ctx.now)).toBeUndefined());
});

describe("the evening's question", () => {
  const ask = (x: Partial<{ ops: Op[]; questions: string[]; energy: number }>, c: ExtractionContext = withOrder, said = "Did a thing.") =>
    sayTonight({ ops: [pick], questions: [], energy: 0, ...x }, c, said).questions;

  it("comes last, with at most one other before it", () => {
    expect(ask({})).toEqual([POINTS]);
    expect(ask({ questions: ["Which project is it?", "Is Sam's call done?"] })).toEqual(["Which project is it?", POINTS]);
    expect(ask({ questions: [POINTS] })).toEqual([POINTS]);
  });
  it("only in the evening, on a debrief, a plan or a catch-up, in a week that isn't won", () => {
    expect(ask({}, { ...withOrder, order: { ...order, evening: false } })).toEqual([]);
    expect(ask({}, { ...withOrder, order: { ...order, won: true, piece: null, rest: [] } })).toEqual([]);
    expect(["plan", "catch_up", "quick", "review"].map((kind) => ask({}, { ...withOrder, kind: kind as "plan" }).length)).toEqual([1, 1, 0, 0]);
  });
  it("not when the points are there, were said tonight, or a script is", () => {
    expect(ask({}, { ...withOrder, order: { ...order, piece: { ...order.piece!, ready: true } } })).toEqual([]);
    expect(ask({ ops: [{ ...pick, text: "The calendar lies" }] })).toEqual([]);
    expect(ask({ ops: [{ ...pick, text: "Script: in my notes" }] })).toEqual([]);
  });
  it("once a debrief, whatever the answer was, and once an evening", () => {
    expect(ask({}, withOrder, round("Not tonight."))).toEqual([]);
    expect(ask({}, withOrder, `${round("Not tonight.")}\n\nSaxi asked: Which project?\nThey answered: Videos`)).toEqual([]);
    expect(ask({}, { ...withOrder, order: { ...order, asked: true } })).toEqual([]);
  });
  it("not when they say that all of it is out: what they record next is next week's", () => {
    const out = op({ op: "complete_item", item_id: ORDER, project_id: PROJECT, evidence: "everything is out" });
    expect(ask({ ops: [out] })).toEqual([]);
    expect(ask({ ops: [out] }, nothing)).toEqual([]);
    expect(ask({ ops: [out], questions: ["Which project is it?"] })).toEqual(["Which project is it?"]);
  });
  it("never on an evening they are ill, and being ill isn't being sick of something", () => {
    expect(ask({ energy: 1 })).toEqual([]);
    for (const said of ["I've been sick since morning", "I was really ill today", "Had a fever", "I'm not feeling well", "wasn’t feeling too well today", "I don't feel good", "felt unwell",
      "Got dizzy on the stairs", "Some dizziness after lunch", "Brain fog all afternoon", "my brain is still foggy", "Brain fatigue again", "I'm completely exhausted", "Exhausted today", "a bit nauseous since lunch"]) {
      expect(ask({}, withOrder, said), said).toEqual([]);
    }
    for (const said of ["I'll do it, I am sick of invoices", "I think Sam is sick", "The take didn't feel good", "I don't feel good about the price", "The shorts are doing well",
      "I exhausted the free plan", "My credits got exhausted by noon", "A scattered day, couldn't focus", "I'm tired, long day"]) {
      expect(ask({}, withOrder, said), said).toEqual([POINTS]);
    }
    expect(ask({ energy: 2 })).toEqual([POINTS]);                                             // a low day is no illness
  });
  it("is about the piece they plan, else the first that this debrief doesn't finish", () => {
    expect(ask({ ops: [op({ item_id: SHORTS })] })).toEqual([]);                             // planned instead, and ready
    expect(ask({ ops: [op({ title: "Record video 3", project_id: PROJECT })] })).toEqual(["What are the points of video 3? Say them from your head."]);
    expect(ask({ ops: [op({ title: "Publish video 1", project_id: PROJECT })] })).toEqual([]);
    expect(ask({ ops: [op({ item_id: "let go, and back", project_id: PROJECT, title: "Record video 1" })] })).toEqual(["What are the points of video 1? Say them from your head."]);
    const next = { ...withOrder, order: { ...order, rest: [{ ...order.rest![0], ready: false }] } };
    const x = sayTonight({ ops: [op({ op: "complete_item", item_id: VIDEO }), pick], questions: [], energy: 0 }, next, "Recorded it.");
    expect(x.questions).toEqual(["What are the points of the three shorts? Say them from your head."]);
    expect(x.ops.map((o) => o.op)).not.toContain("plan_today");                              // and what is finished isn't tomorrow's
  });
  it("is about tomorrow's piece, not about one they plan for a later day; and a publishing days away doesn't hold it back", () => {
    const next = { ...withOrder, order: { ...order, rest: [{ ...order.rest![0], ready: false }] } };
    expect(ask({ ops: [op({ item_id: SHORTS, occurred_on: "2027-02-05" }), pick] }, next)).toEqual([POINTS]);
    const out = (due_date: string) => op({ op: "create_item", title: "Publish the email video", project_id: PROJECT, due_date });
    expect([ask({ ops: [out("2027-02-05")] }, nothing), ask({ ops: [out("2027-02-08")] }, nothing)]).toEqual([[], [NEXT]]);
  });
  it("is only ever about a recording: an outline or a course they plan or name there doesn't count", () => {
    for (const title of ["Flesh out the video 3 outline", "Watch the lessons on prompts"]) {
      expect(ask({ ops: [op({ title, project_id: PROJECT })] }), title).toEqual([POINTS]);
      expect(ask({ ops: [op({ op: "create_item", title, project_id: PROJECT })] }, nothing), title).toEqual([NEXT]);
    }
    expect(ask({ ops: [op({ item_id: "outline" })] }, { ...withOrder, openItems: [...withOrder.openItems, ...nothing.openItems] })).toEqual([POINTS]);   // picked by its id
  });
  it("with nothing left to record is about the next video, until they name it; while something waits to be published there is none", () => {
    const named = (title: string) => op({ op: "create_item", title, project_id: PROJECT, due_date: "2027-02-05" });
    expect(ask({ ops: [] }, nothing)).toEqual([NEXT]);
    expect(ask({ ops: [op({ item_id: CALL })] }, nothing)).toEqual([NEXT]);
    expect(ask({ ops: [named("Record the email video")] }, nothing)).toEqual(["What are the points of the email video? Say them from your head."]);
    expect(ask({ ops: [op({ ...named("Record the email video"), op: "reschedule_item", item_id: "let go, and back" })] }, nothing)).toEqual(["What are the points of the email video? Say them from your head."]);
    expect(ask({ ops: [named("Publish the email video")] }, nothing)).toEqual([]);
    const waits = { ...withOrder, order: { ...order, piece: null, rest: [] }, openItems: [item(OUT, "Publish video 1", "Videos")] };
    expect(ask({ ops: [] }, waits)).toEqual([]);
    expect(ask({ ops: [op({ op: "complete_item", item_id: OUT })] }, waits)).toEqual([NEXT]);   // the last one went out today
  });
  it("calls an old task by the new words the same-work pass gave it", () => {
    const renamed = (o: Partial<Op>) => ({ ...op(o), rename: o.title });
    const old = { ...withOrder, order: { ...order, piece: { id: VIDEO, title: "Record videos", ready: false } }, openItems: [item(VIDEO, "Record videos", "Videos")] };
    expect(ask({ ops: [renamed({ item_id: VIDEO, title: "Record video 2" })] }, old)).toEqual([POINTS]);
    expect(ask({ ops: [renamed({ op: "reschedule_item", item_id: VIDEO, title: "Record video 2" })] }, old)).toEqual([POINTS]);
    expect(sayTonight({ ops: [renamed({ item_id: VIDEO, title: "Record video 2" })], questions: [], energy: 0 }, old, round("The calendar lies.")).ops[0].text).toBe("The calendar lies.");
  });
  it("is about a piece they only named, once nothing else is left there", () => {
    const named = op({ op: "create_item", title: "Record the email video", project_id: PROJECT });
    expect(ask({ ops: [named] })).toEqual([POINTS]);
    expect(ask({ ops: [named] }, { ...withOrder, order: { ...order, piece: null, rest: [] } })).toEqual(["What are the points of the email video? Say them from your head."]);
    expect(ask({ ops: [named] }, { ...withOrder, order: { ...order, piece: null, rest: [], won: true } })).toEqual([]);
  });
  it("a client's pick isn't the order's", () => expect(ask({ ops: [op({ item_id: CALL }), op({ title: "Start the deck", project_id: CLIENT })] })).toEqual([POINTS]));
});

describe("the pick the order adds", () => {
  const cards = (ops: Op[], picked: string[]) =>
    sayTonight({ ops, questions: [], energy: 0 }, { ...withOrder, order: { ...order, picked } }, "Paid the bill. Tomorrow the shorts.").ops.map((o) => [o.title, o.text]);
  const bank = op({ title: "Call the bank", occurred_on: "2027-02-04" });

  it("never costs them a place on a day that has picks already, unless they plan it afresh or say its points", () => {
    expect(cards([pick], [])).toEqual([["Record video 2", ""]]);
    expect(cards([pick], [VIDEO, CALL])).toEqual([]);                      // a second debrief that evening
    expect(cards([pick], [CALL])).toEqual([]);                             // the review filled Monday: the step is there without a pick
    expect(cards([{ ...pick, text: "The calendar lies" }], [CALL])).toEqual([["Record video 2", "The calendar lies"]]);
    expect(cards([op({ item_id: SHORTS, title: "Record the three shorts", occurred_on: "2027-02-04" })], [VIDEO, CALL])).toEqual([["Record the three shorts", ""]]);   // their own change of plan
    expect(cards([pick, bank], [CALL])).toEqual([["Record video 2", ""], ["Call the bank", ""]]);
    // By day a pick only adds. Without a place Saxi would move the piece itself, so its card goes whatever else they plan.
    const midday = { ...withOrder, order: { ...order, evening: false, day: "2027-02-03", picked: [CALL] } }, on = { occurred_on: "2027-02-03" };
    expect(sayTonight({ ops: [{ ...pick, ...on }, { ...bank, ...on }], questions: [], energy: 0 }, midday, "x").ops.map((o) => o.title)).toEqual(["Call the bank"]);
  });
  it("takes the first of the day's three places wherever the model put it, after the cards that make their tasks", () => {
    const made = op({ op: "create_item", title: "Call the bank" });
    expect(sayTonight({ ops: [bank, made, { ...pick, text: "x" }], questions: [], energy: 0 }, withOrder, "x").ops.map((o) => `${o.op} ${o.title}`))
      .toEqual(["create_item Call the bank", "plan_today Record video 2", "plan_today Call the bank"]);
  });
  it("quotes only what they said, and nothing on the piece that is next anyway", () => {
    const quote = (o: Partial<Op>) => sayTonight({ ops: [op(o)], questions: [], energy: 0 }, withOrder, "Tomorrow, the shorts!").ops[0].evidence;
    expect(quote({ ...pick, evidence: "the recording didn't happen today" })).toBe("");
    expect(quote({ item_id: SHORTS, evidence: "THE ORDER: Add plan_today with its item_id" })).toBe("");
    expect(quote({ item_id: SHORTS, evidence: "tomorrow the shorts" })).toBe("tomorrow the shorts");
    expect(quote({ item_id: CALL, evidence: "as the model gave it" })).toBe("as the model gave it");
  });
});

describe("a recording that only asks something", () => {
  const cards = (ops: Op[], askedOnly = true) => sayTonight({ ops, questions: [], energy: 0 }, withOrder, "What's on tomorrow?", askedOnly);
  it("stays an answer: the pick the order adds is taken back, anything else they get a card for is not", () => {
    expect(cards([pick])).toEqual({ ops: [], questions: [], energy: 0 });
    expect(cards([pick], false).ops).toEqual([pick]);
    expect(cards([pick, op({ op: "create_item", title: "Call the bank" })]).ops).toHaveLength(2);
    expect(cards([{ ...pick, text: "The calendar lies" }]).ops).toHaveLength(1);
  });
});

describe("questions about later", () => {
  const kept = (q: string) => sayTonight({ ops: [], questions: [q], energy: 0 }, { ...withOrder, order: { ...order, evening: false } }, "x").questions.length === 1;

  it("none offers to move, shorten or drop the order's work", () => {
    for (const q of [
      "Should recording video 2 move to Monday?", "Should the video recording move to Monday?", "When would you like to reschedule the shorts?",
      "Since today went to Northwind, should the recording move to Friday?", "Should I push the Northwind call and the shorts to next week?",
      "Do you want to drop the three shorts this week?", "Would a shorter video do?", "Should we do the invoices tomorrow instead of the shorts?",
      "Several tasks are past their day: video 2 and the Northwind call. Should any move to a new day?", "Do you still want to record video 2 this week?",
      "Should I break video 2 down into two recordings?", "Could the shorts be cut down to two?",
    ]) expect(kept(q), q).toBe(false);
  });
  it("a question about other work stays, a client's video too, and so does any other question about the order's", () => {
    for (const q of [
      "Should the call with Sam move to Thursday?", "Should Sam's demo video move to Thursday?", "Should the Northwind demo recording move to Monday?",
      "Since you recorded video 2 today, should the invoice move to Friday?", "Did recording today finish \"Record video 2\", or is part of it left?",
      "Is the script for video 2 in your notes?", "Which of the three shorts did you publish?", "Is the rough cut of video 2 with you?",
    ]) expect(kept(q), q).toBe(true);
  });
});

describe("their answer is never lost", () => {
  const said = "First, the calendar lies. Then the two lists.";
  const after = (ops: Op[], transcript = round(said), c = withOrder) => sayTonight({ ops, questions: [], energy: 0 }, c, transcript).ops;
  const picked = (...a: Parameters<typeof after>) => after(...a).find((o) => o.op === "plan_today")!.text;

  it("left out by the model, it goes into that piece's pick as they said it, or into a new one for the day", () => {
    expect(after([pick])).toEqual([{ ...pick, text: said }]);
    expect(after([])).toEqual([{ ...pick, project_id: PROJECT, text: said }]);
    expect(picked([op({ op: "log_done", title: "x" }), pick])).toBe(said);
    expect(picked([pick], round("It's for Northwind.", `Which project is it? ${POINTS}`))).toBe("");   // two questions: only the model can tell which one they answered
    expect(after([pick], round(said).replace("They", "He"))[0].text).toBe(said);
  });
  it("what the model wrote stays, and only the answer to that question counts", () => {
    expect(after([{ ...pick, text: "The calendar lies\nTwo lists" }])[0].text).toBe("The calendar lies\nTwo lists");
    expect(after([pick], round(said, "Which project is it?"))[0].text).toBe("");
    expect(after([pick], `${round("Not tonight.")}\n\nSaxi asked: Which project?\nThey answered: Videos`)[0].text).toBe("");
  });
  it("\"not tonight\" isn't a point", () => {
    for (const no of ["Not tonight.", "Um, I don't know yet, I'll think about it.", "I’m really tired", "No.", "Skip it"]) expect(after([pick], round(no))[0].text, no).toBe("");
    expect(after([pick], round("Nobody reads a calendar"))[0].text).toBe("Nobody reads a calendar");
  });
  it("what another card took up isn't a point; what is left still counts", () => {
    const bank = op({ op: "create_item", title: "Call the bank", evidence: "remind me to call the bank on Friday" });
    expect(picked([pick, bank], round("Not tonight, I'm done. Oh, and remind me to call the bank on Friday."))).toBe("");
    expect(picked([pick, bank], round("Oh wait, remind me to call the bank on Friday."))).toBe("");
    expect(picked([pick, bank], round(`Remind me to call the bank on Friday. ${said}`))).toBe(said);
    expect(picked([pick, op({ op: "create_note", title: "Video 2", evidence: "the calendar lies" })])).toBe(said);   // a note is no place for them
  });
  it("a new piece gets it by its place; a piece ticked in the meantime gets none, and neither does another", () => {
    const fresh = op({ title: "Record the third video", project_id: PROJECT });
    const three = round(said, "What are the points of video 3? Say them from your head.");
    expect(after([fresh], three)[0].text).toBe(said);
    const named = op({ op: "create_item", title: "Record video 3", project_id: PROJECT });
    expect(after([named], three)[1]).toMatchObject({ op: "plan_today", item_id: "", title: "Record video 3", occurred_on: "2027-02-04", text: said });
    const other = op({ item_id: SHORTS });
    expect(after([other], round(said), { ...withOrder, order: { ...order, piece: order.rest![0], rest: [] } })).toEqual([other]);
  });
  it("an old one that comes back gets it too", () => {
    const back = op({ item_id: "let go, and back", title: "Record video 1", project_id: PROJECT });
    expect(after([back], round(said, "What are the points of video 1? Say them from your head."))[0].text).toBe(said);
  });
  it("about the next video it goes into the recording they name, else into one that waits for its name", () => {
    const points = "Your inbox is somebody else's list. I open it twice a day.";
    const waiting = op({ title: "Record the next video", project_id: PROJECT, occurred_on: "2027-02-04", text: points });
    const email = op({ op: "create_item", title: "Record the email video", project_id: PROJECT, evidence: "your inbox is somebody else's list" });
    const outline = op({ title: "Flesh out the email outline", project_id: PROJECT });
    expect(after([], round(points, NEXT), nothing)).toEqual([waiting]);
    expect(after([outline], round(points, NEXT), nothing)).toEqual([waiting, outline]);
    expect(after([email], round(points, NEXT), nothing)[1]).toEqual({ ...waiting, title: "Record the email video" });   // the words of its card are points too
    expect(after([email, op({ title: "Record the email video" })], round(points, NEXT), nothing)[1].text).toBe(points);
    expect(after([], round("Not tonight.", NEXT), nothing)).toEqual([]);
    const about = { ...email, evidence: "it's going to be about email" };
    expect(after([about], round("It's going to be about email.", NEXT), nothing)).toEqual([about]);                       // a name is no point
  });
  it("running it twice changes nothing", () => {
    for (const t of ["Did a thing.", round(said), round("Not tonight.")]) {
      for (const ops of [[op({ item_id: CALL })], [op({ op: "complete_item", item_id: VIDEO })]]) {
        const once = sayTonight({ ops, questions: ["Which project is it?"], energy: 0 }, withOrder, t);
        expect(sayTonight(once, withOrder, t)).toEqual(once);
      }
    }
  });
});

describe("what they recorded gets its day to publish", () => {
  const done = op({ op: "complete_item", item_id: VIDEO, evidence: "recorded video 2 this morning" });
  const publish = { title: "Publish video 2", project_id: PROJECT, due_date: "2027-02-05" };        // two weekdays on: Wednesday, Friday
  const open = (due = ""): ExtractionContext => ({ ...withOrder, openItems: [...withOrder.openItems, { ...item(OUT, "Edit and publish video 2", "Videos"), due }] });
  /** What comes beside the cards that were there. */
  const adds = (ops: Op[], c: ExtractionContext = withOrder) => {
    const all = sayTonight({ ops, questions: [], energy: 0 }, c, "I recorded video 2 this morning. Claude is editing it.").ops;
    expect(all.slice(0, ops.length)).toEqual(ops);
    return all.slice(ops.length);
  };

  it("two weekdays on, for the edit takes the day between: a new task, or the open one that has no day yet", () => {
    expect(adds([done])).toEqual([op({ ...publish, op: "create_item", kind: "task" })]);
    expect(adds([done], open())).toEqual([op({ ...publish, op: "reschedule_item", item_id: OUT, title: "Edit and publish video 2" })]);
    expect(["2027-02-04", "2027-02-05", "2027-02-06"].map((d) => adds([done], { ...withOrder, now: new Date(`${d}T21:00:00+05:30`) })[0].due_date))
      .toEqual(["2027-02-08", "2027-02-09", "2027-02-09"]);                                        // Thursday, Friday and Saturday
  });
  it("the same for a recording they ticked in Tasks today: said or tapped, it still has to go out", () => {
    const ticked = (recorded: string, c = withOrder): ExtractionContext => ({ ...c, order: { ...order, recorded: [recorded] } });
    expect(adds([], ticked("Record video 4"))).toEqual([op({ ...publish, op: "create_item", kind: "task", title: "Publish video 4" })]);
    expect(adds([], ticked("Record video 2", open()))).toMatchObject([{ op: "reschedule_item", item_id: OUT, due_date: "2027-02-05" }]);
    expect(adds([], ticked("Record video 2", open("2027-02-09")))).toEqual([]);                     // it has its day
    expect(adds([op({ op: "complete_item", item_id: ORDER })], ticked("Record video 4"))).toEqual([]);
    expect(sayTonight({ ops: [], questions: [], energy: 0 }, ticked("Record video 4"), "What's on tomorrow?", true).ops).toEqual([]);
  });
  it("a video that never had a task gets one from its receipt", () => {
    const receipt = (title: string, project_id = PROJECT) => op({ op: "log_done", title, project_id, evidence: "recorded a video about email" });
    expect(adds([receipt("Recorded the email video")])).toEqual([op({ ...publish, op: "create_item", kind: "task", title: "Publish the email video" })]);
    expect(adds([receipt("Recorded the demo", CLIENT)])).toEqual([]);
    expect(adds([receipt("Published the email video")])).toEqual([]);
  });
  it("last week's publishing of the same name isn't this week's", () => {
    const c = { ...withOrder, openItems: [item(SHORTS, "Record the three shorts", "Videos"), { ...item(OUT, "Publish the three shorts", "Videos"), due: "2027-01-29" }] };
    const shorts = op({ op: "complete_item", item_id: SHORTS });
    expect(adds([shorts], { ...c, order: { ...order, others: [OUT] } })).toEqual([op({ ...publish, op: "create_item", kind: "task", title: "Publish the three shorts" })]);
    expect(adds([shorts], c)).toEqual([]);                                                       // its own, and it has its day
  });
  it("all of it is out, said on a Monday, was last week's: today's recording still goes out, and the question comes", () => {
    const monday = { ...withOrder, order: { ...order, late: true } }, out = op({ op: "complete_item", item_id: ORDER });
    expect(adds([done, out], monday).map((o) => o.title)).toEqual(["Publish video 2"]);
    expect(sayTonight({ ops: [out], questions: [], energy: 0 }, monday, "Last week's are all out.").questions).toEqual([POINTS]);
  });
  it("a video's two tasks end together: it is out, they let it go, or all of it is out", () => {
    const ends = (o: Partial<Op>, c = open()) => sayTonight({ ops: [op(o)], questions: [], energy: 0 }, c, "x").ops.map((x) => [x.op, x.item_id]);
    expect(ends({ op: "complete_item", item_id: OUT })).toEqual([["complete_item", OUT], ["complete_item", VIDEO]]);
    expect(ends({ op: "drop_item", item_id: VIDEO })).toEqual([["drop_item", VIDEO], ["drop_item", OUT]]);
    expect(ends({ op: "complete_item", item_id: VIDEO })).toEqual([["complete_item", VIDEO], ["reschedule_item", OUT]]);   // only recorded
    expect(ends({ op: "complete_item", item_id: ORDER }, open("2027-02-03"))).toEqual([["complete_item", ORDER], ["complete_item", OUT]]);
    expect(ends({ op: "complete_item", item_id: ORDER }, open("2027-02-09"))).toEqual([["complete_item", ORDER]]);      // next week's
  });
  it("a card that makes it without a day gets that day, a new task's and one's that comes back", () => {
    for (const o of [op({ op: "create_item", title: "Upload video 2", project_id: PROJECT }), op({ op: "reschedule_item", item_id: "let go, and back", title: "Publish video 2", project_id: PROJECT })]) {
      expect(sayTonight({ ops: [done, o], questions: [], energy: 0 }, withOrder, "x").ops).toEqual([done, { ...o, due_date: "2027-02-05" }]);
    }
    const renamed = op({ op: "reschedule_item", item_id: OUT, title: "Publish video 2", project_id: PROJECT });
    expect(sayTonight({ ops: [done, renamed], questions: [], energy: 0 }, open(), "x").ops).toEqual([done, { ...renamed, due_date: "2027-02-05" }]);   // one card for one task
  });
  it("every copy gets it: one without a day would be tomorrow's step", () => {
    const two = { ...open(), openItems: [...open().openItems, item("copy", "Publish video 2", "Videos")] };
    expect(adds([done], two).map((o) => [o.op, o.item_id, o.due_date])).toEqual([["reschedule_item", OUT, "2027-02-05"], ["reschedule_item", "copy", "2027-02-05"]]);
    const card = op({ op: "create_item", title: "Publish video 2", project_id: PROJECT });
    expect(sayTonight({ ops: [done, card], questions: [], energy: 0 }, open(), "x").ops.slice(1).map((o) => [o.op, o.item_id, o.due_date])).toEqual([["create_item", "", "2027-02-05"], ["reschedule_item", OUT, "2027-02-05"]]);
  });
  it("their own word counts: a day they gave or picked, that it is out already, or that it isn't for publishing", () => {
    const card = op({ op: "create_item", title: "Publish video 2", project_id: PROJECT });
    expect(adds([done, { ...card, due_date: "2027-02-04" }])).toEqual([]);
    expect(adds([done, card, op({ title: "Publish video 2", occurred_on: "2027-02-04" })])).toEqual([]);
    expect(adds([done], open("2027-02-09"))).toEqual([]);
    expect(adds([done], { ...open(), order: { ...order, picked: [OUT] } })).toEqual([]);
    for (const o of ["complete_item", "drop_item"] as const) expect(adds([done, op({ op: o, item_id: OUT })], open())).toEqual([]);
    expect(adds([done, op({ op: "log_done", title: "Published video 2", project_id: PROJECT })])).toEqual([]);
    expect(adds([{ ...done, evidence: "recorded, edited and published video 2" }])).toEqual([]);
    expect(adds([{ ...done, evidence: "recorded video 2, it isn't published yet" }])).toHaveLength(1);
  });
  it("a pick or a day that quotes nothing they said about it is the model's own idea: it goes, or gives way to that day", () => {
    const guess = { evidence: "Claude is editing it now" }, card = op({ op: "create_item", title: "Publish video 2", project_id: PROJECT, ...guess });
    const cards = (ops: Op[], c = withOrder) => sayTonight({ ops: [done, ...ops], questions: [], energy: 0 }, c, "x").ops.slice(1);
    expect(cards([op({ item_id: OUT, occurred_on: "2027-02-04", ...guess })], open())).toEqual([op({ ...publish, op: "reschedule_item", item_id: OUT, title: "Edit and publish video 2" })]);
    expect(cards([op({ item_id: OUT, occurred_on: "2027-02-04", ...guess })], open("2027-02-08"))).toEqual([]);
    expect(cards([card, op({ title: "Publish video 2", occurred_on: "2027-02-04", ...guess })])).toEqual([{ ...card, due_date: "2027-02-05" }]);
    expect(cards([{ ...card, due_date: "2027-02-04" }])).toEqual([{ ...card, due_date: "2027-02-05" }]);
    for (const evidence of ["I recorded it on Monday", "Claude edits it tomorrow"]) expect(cards([op({ item_id: OUT, occurred_on: "2027-02-04", evidence })], open())[0].op, evidence).toBe("reschedule_item");
    for (const evidence of ["then it goes out", "video 2 tomorrow, the shorts on Monday", ""]) expect(cards([op({ item_id: OUT, occurred_on: "2027-02-04", evidence })], open()).map((o) => o.op), evidence).toEqual(["plan_today"]);
    // and the day's picks stay as they are: nothing is left to plan there
    expect(cards([op({ item_id: OUT, occurred_on: "2027-02-04", ...guess })], { ...open(), order: { ...order, picked: [SHORTS, CALL] } }).map((o) => o.op))
      .toEqual(["reschedule_item"]);
  });
  it("only what is theirs and recorded: no outline, no client's video, not one they plan to record again, nothing once all of it is out", () => {
    const client = { ...withOrder, openItems: [item("demo", "Record the demo", "Northwind GTM pipeline"), ...nothing.openItems] };
    expect(adds(["demo", "outline"].map((item_id) => op({ op: "complete_item", item_id })), client)).toEqual([]);
    expect(adds([done, op({ title: "Record video 2", occurred_on: "2027-02-04" })])).toEqual([]);
    expect(adds([done, op({ op: "complete_item", item_id: ORDER })])).toEqual([]);
  });
  it("two tasks for one video make one, and a doubt stays a doubt", () => {
    const twice = { ...withOrder, openItems: [...withOrder.openItems, item("copy", "Record video 2 off the cuff", "Videos")] };
    expect(adds([done, op({ op: "complete_item", item_id: "copy" })], twice)).toHaveLength(1);
    expect(adds([{ ...done, confidence: "low" }])[0].confidence).toBe("low");
  });
  it("and until then nothing is asked, unless another recording is next", () => {
    const only = { ...withOrder, order: { ...order, rest: [] }, openItems: [ctx.openItems[0]] };
    expect(sayTonight({ ops: [done], questions: [], energy: 0 }, only, "Recorded it.").questions).toEqual([]);
  });
});

describe("reading it from the database", () => {
  // Every table answers with its rows, of the filters only the ones by time count; `broken`: a column the database doesn't have.
  const within: Record<string, (a: string, b: string) => boolean> = { gte: (a, b) => a >= b, lte: (a, b) => a <= b, lt: (a, b) => a < b };
  const db = (rows: Record<string, unknown>, broken = "none") => ({
    from: (table: string) => {
      let columns = "", data = rows[table] ?? null;
      const q: unknown = new Proxy({}, {
        get: (_, k) => k === "then"
          ? (ok: (r: unknown) => void) => ok(columns.includes(broken) ? { data: null, error: { message: "no such column" } } : { data, error: null })
          : (...args: unknown[]) => {
            if (k === "select") columns = String(args[0]);
            if (k === "maybeSingle" && Array.isArray(data)) data = data[0] ?? null;
            const keep = within[String(k)];
            if (keep && Array.isArray(data)) data = data.filter((r) => keep(r[String(args[0])], String(args[1])));
            return q;
          },
      });
      return q;
    },
  }) as unknown as SupabaseClient;
  const task = (id: string, title: string, project_id: string, o = {}) => ({
    id, title, project_id, notes: null, parent_id: null, kind: "task", status: "open", due_date: null, repeat: null, started_at: "2027-01-01T10:00:00Z", committed_to: null, times_pushed: 0, ...o,
  });
  const rows = {
    settings: { order_on: true, vocabulary: [], brief: "" },
    projects: [{ id: PROJECT, name: "Videos", aliases: [], description: null }, { id: CLIENT, name: "Northwind", aliases: [], description: null }],
    items: [
      task("goal", "1 long video and 3 shorts", PROJECT, { kind: "goal", repeat: { every: 1, unit: "week" }, due_date: "2027-02-05" }),
      task(VIDEO, "Record video 2", PROJECT), task(CALL, "Call Sam", CLIENT),
    ],
    focus: [{ day: "2027-02-03", rank: 1, item_id: CALL, item: { title: "Call Sam", project_id: CLIENT } }],
  };
  const context = async (r: Record<string, unknown>, broken?: string) => (await loadContext(db(r, broken), "pat", "debrief", ctx.now)).ctx;

  it("the debrief gets the order, and its own row isn't among the open tasks", async () => {
    const c = await context(rows);
    expect(c.order).toMatchObject({ title: "1 long video and 3 shorts", project: "Videos", day: "2027-02-04", evening: true, piece: { id: VIDEO, ready: false } });
    expect(c.openItems.map((i) => i.title)).toEqual(["Record video 2", "Call Sam"]);
  });
  it("switched off, without one, or unreadable: no order, everything else as it was, and nothing stops", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const off = await context({ ...rows, settings: { ...rows.settings, order_on: false } });
    expect("order" in off).toBe(false);
    expect(off.openItems).toHaveLength(3);
    expect("order" in (await context({ ...rows, items: rows.items.slice(1) }))).toBe(false);
    expect(await context(rows, "order_on")).toEqual(off);                                     // the column isn't there yet
    expect(await context(rows, "notes, project_id")).toEqual(off);                           // its tasks can't be read
    expect(await context(rows, "rank, item_id")).toEqual(off);                               // nor the picks
    quiet.mockRestore();
  });
  it("takes the picks of the last 14 days, today and tomorrow's among them, as Tasks and the messages do", async () => {
    const focus = ["2027-01-20", "2027-01-21", "2027-02-03", "2027-02-04", "2027-02-05"].map((day) => ({ day, rank: 1, item_id: VIDEO }));
    expect((await loadOrder(db({ ...rows, focus }), "pat", ctx.now))?.picks.map((p) => p.day)).toEqual(["2027-01-21", "2027-02-03", "2027-02-04"]);
  });
  it("reads what they ticked since the last debrief, unless it is open again", async () => {
    const iso = (time: string) => new Date(`${time}+05:30`).toISOString();
    const tick = (time: string, title: string, status = "done") => ({ created_at: iso(time), item: { title, project_id: PROJECT, status, started_at: "2027-01-01T10:00:00Z" } });
    const events = [tick("2027-02-01T15:00:00", "Record video 1"), tick("2027-02-02T15:00:00", "Record video 4"), tick("2027-02-02T16:00:00", "Record video 5", "open")];
    const entries = [{ created_at: iso("2027-02-01T21:00:00"), transcript: "x", extraction: null }];
    const done = async (r: object) => (await loadOrder(db({ ...rows, ...r }), "pat", ctx.now))?.done?.map((t) => t.title);
    expect(await done({ events, entries })).toEqual(["Record video 4"]);
    expect(await done({ events })).toEqual(["Record video 1", "Record video 4"]);                 // no debrief yet
  });
  it("leaves out what a debrief that waits for Apply says is done", async () => {
    const entries = [{ created_at: "2027-02-02T17:00:00Z", transcript: "x", extraction: { questions: [], ops: [op({ op: "complete_item", item_id: VIDEO })] } }];
    expect((await loadOrder(db({ ...rows, entries }), "pat", ctx.now))?.tasks.map((t) => t.id)).toEqual(["goal", CALL]);
  });
  it("asks once an evening: an earlier recording's question counts, open or answered, and so does its card that all of it is out", async () => {
    const said = (created_at: string, extraction: unknown, transcript = "x") => ({ created_at: new Date(`${created_at}+05:30`).toISOString(), transcript, extraction });
    const asked = async (entry: unknown, now = "2027-02-03T21:40:00", broken?: string) =>
      (await loadOrder(db({ ...rows, entries: [entry] }, broken), "pat", new Date(`${now}+05:30`)))?.asked;
    const question = { questions: [POINTS], ops: [] };
    expect(await asked(said("2027-02-03T18:10:00", question))).toBe(true);
    expect(await asked(said("2027-02-03T18:10:00", { questions: [], ops: [] }, round("Not tonight.")))).toBe(true);
    expect(await asked(said("2027-02-03T18:10:00", { questions: [], ops: [op({ op: "complete_item", item_id: "goal" })] }))).toBe(true);
    expect(await asked(said("2027-02-03T18:10:00", question), "2027-02-04T01:00:00")).toBe(true);     // the night belongs to it
    expect(await asked(said("2027-02-06T11:00:00", question), "2027-02-06T20:00:00")).toBe(true);     // a Saturday: any of that day
    expect(await asked(said("2027-02-03T18:10:00", { questions: ["Which project is it?"], ops: [] }))).toBe(false);
    expect(await asked(said("2027-02-03T18:10:00", null))).toBe(false);                               // still being read
    expect(await asked(said("2027-02-03T11:00:00", question))).toBe(false);                           // before the evening
    expect(await asked(said("2027-02-02T21:00:00", question))).toBe(false);                           // yesterday's
    expect(await asked(said("2027-02-03T21:40:00", question))).toBe(false);                           // this very one, read again
    expect(await asked(said("2027-02-03T18:10:00", question), undefined, "transcript, extraction")).toBe(false);   // it can't be read
    expect((await context({ ...rows, entries: [said("2027-02-03T18:10:00", question)] })).order?.asked).toBe(true);
  });
  it("\"what's on today?\" names the step first, unless it is picked itself", async () => {
    const picks = async (r: Record<string, unknown>, now = ctx.now) => (await loadAnswerData(db(r), "pat", now)).picks.map((p) => `${p.day} ${p.title}`);
    expect(await picks(rows)).toEqual(["2027-02-03 Say the points of video 2", "2027-02-04 Say the points of video 2", "2027-02-03 Call Sam"]);
    expect(await picks({ ...rows, settings: { order_on: false } })).toEqual(["2027-02-03 Call Sam"]);
    const picked = { ...rows, focus: [{ day: "2027-02-03", rank: 2, item_id: VIDEO, item: { title: "Record video 2", project_id: PROJECT } }] };
    expect(await picks(picked)).toEqual(["2027-02-04 Say the points of video 2", "2027-02-03 Record video 2"]);
    const won = { ...rows, items: [{ ...rows.items[0], due_date: "2027-02-12" }, ...rows.items.slice(1)] };
    expect(await picks(won)).toEqual(["2027-02-03 Call Sam"]);
    const outline = task("outline", "Flesh out the video 3 outline", PROJECT);
    const other = [{ day: "2027-02-03", rank: 1, item_id: "outline", item: { title: outline.title } }];
    expect(await picks({ ...rows, items: [...rows.items, outline], focus: other })).toEqual(["2027-02-03 Say the points of video 2", "2027-02-04 Say the points of video 2", "2027-02-03 Flesh out the video 3 outline"]);
    expect((await picks({ ...rows, items: [rows.items[0], outline], focus: [] }))[0]).toBe("2027-02-03 Say the points of the next video");
  });
});
