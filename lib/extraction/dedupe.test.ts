// matchSameWork: work named again in other words, with the model stubbed and a database that only knows its filters.
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Op } from "./schema";

vi.mock("@/lib/ai/gemini", () => ({ generateJson: vi.fn() }));
vi.mock("@/lib/ai/claude", () => ({ generateJson: vi.fn() }));
const gemini = vi.mocked((await import("@/lib/ai/gemini")).generateJson);
const claude = vi.mocked((await import("@/lib/ai/claude")).generateJson);
const { matchSameWork } = await import("./dedupe");
const { composeNotes } = await import("@/lib/notes/compose");

const ctx: Parameters<typeof matchSameWork>[2] = {
  now: new Date("2027-02-01T21:40:00+05:30"), kind: "debrief", openItems: [], notes: [], recentSummaries: [],     // a Monday
  projects: [{ id: "videos", name: "Videos", aliases: ["the channel"] }, { id: "northwind", name: "Northwind", aliases: [] }],
  order: { project_id: "videos" } as never,                    // all that is read of it
};
const op = (o: Partial<Op>): Op => ({
  op: "create_item", item_id: "", note_id: "", project_id: "videos", new_project_name: "", kind: "none", title: "", text: "",
  due_date: "", occurred_on: "", committed_to: "", why: "", reopen_if: "", confidence: "high", evidence: "", ...o,
});
type Row = Record<string, unknown> & { id: string };
const task = (id: string, o: Record<string, unknown> = {}): Row => ({
  id, title: id, user_id: "pat", project_id: "videos", parent_id: null, kind: "task", status: "open", due_date: null, repeat: null,
  started_at: "2027-01-04T10:00:00Z", last_touched_at: "2027-01-20T10:00:00Z", ...o,
});
const intro = task("Record the intro video", { due_date: "2027-01-29" });
const edit = task("Edit the intro video");
const out = task("Publish the intro video");
const shorts = task("Record the shorts", { status: "dropped", due_date: "2027-01-15" });

const db = (rows: Row[]) => ({
  from: () => {
    let out = rows;
    const keep = (ok: (r: Row) => boolean) => { out = out.filter(ok); return q; };
    const q = {
      select: () => q, order: () => q, limit: () => q,
      eq: (k: string, v: unknown) => keep((r) => r[k] === v), is: (k: string, v: unknown) => keep((r) => r[k] === v),
      in: (k: string, all: unknown[]) => keep((r) => all.includes(r[k])),
      then: (done: (r: unknown) => void) => done({ data: out, error: null }),
    };
    return q;
  },
}) as unknown as SupabaseClient;

/** The model's answer: the ids for card 1, card 2, … */
const says = (...ids: string[][]) => gemini.mockResolvedValueOnce({
  text: JSON.stringify({ cards: ids.map((task_ids, i) => ({ card: i + 1, task_ids, reason: "" })) }), usage: { provider: "gemini", model: "m", ms: 1 },
});
const run = async (ops: Op[], rows = [intro, edit, shorts], c = ctx) => {
  const r = await matchSameWork(db(rows), "pat", c, ops, "what was said");
  return { ...r, ops: ops.flatMap((o) => r.becomes.get(o) ?? [o]) };   // as process-entry.ts does
};
const short = (ops: Op[]) => ops.map((o) => `${o.op} ${o.item_id || `new: ${o.title}`} ${o.due_date || o.occurred_on}`.trim());

beforeEach(() => { gemini.mockReset(); claude.mockReset(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("a new task that is an old one", () => {
  it("brings the old one back on the new day under the new words, and a doubt stays a doubt", async () => {
    says(["Record the intro video"]);
    const { ops, usage } = await run([op({ title: "Shoot the clip for the site", due_date: "2027-02-03", confidence: "low", evidence: "shoot the clip on Wednesday" })]);
    expect(ops).toEqual([op({
      op: "reschedule_item", item_id: "Record the intro video", title: "Shoot the clip for the site", rename: "Shoot the clip for the site",
      due_date: "2027-02-03", confidence: "low", evidence: "shoot the clip on Wednesday",
    })]);
    expect(usage).toMatchObject({ provider: "gemini" });
  });

  it("stays a card when only the words are new, without a day: what was joined is always seen", async () => {
    says(["Record the intro video"], ["Publish the intro video"]);
    const { ops, dropped } = await run([op({ title: "Shoot the clip", due_date: "2027-01-29" }), op({ title: "Post the clip" })], [intro, out]);
    expect(ops).toEqual([
      op({ op: "reschedule_item", item_id: "Record the intro video", title: "Shoot the clip", rename: "Shoot the clip" }),
      op({ op: "reschedule_item", item_id: "Publish the intro video", title: "Post the clip", rename: "Post the clip" }),
    ]);
    expect(dropped.map((d) => d.reason)).toEqual(['already a task: "Record the intro video"', 'already a task: "Publish the intro video"']);   // the old titles stay findable
  });

  it("goes when it changes nothing: open, no day or the same one, the same words but for case, spaces and a full stop", async () => {
    says(["Record the intro video"], ["Publish the intro video"]);
    const { ops, dropped } = await run([op({ title: "record the intro  video.", due_date: "2027-01-29" }), op({ title: "Publish the Intro video" })], [intro, out]);
    expect(ops).toEqual([]);
    expect(dropped.map((d) => [d.op.title, d.op.item_id, d.reason])).toEqual([
      ["record the intro  video.", "Record the intro video", 'already a task: "Record the intro video"'],
      ["Publish the Intro video", "Publish the intro video", 'already a task: "Publish the intro video"'],
    ]);
  });

  it("in the same words only gets the new day", async () => {
    says(["Record the intro video"]);
    expect((await run([op({ title: "Record the intro video.", due_date: "2027-02-03" })])).ops)
      .toEqual([op({ op: "reschedule_item", item_id: "Record the intro video", title: "Record the intro video.", due_date: "2027-02-03" })]);
  });

  it("comes back when it had been let go: without a day too, and on the very day it had", async () => {
    says(["Record the shorts"]);
    expect((await run([op({ title: "Film the three shorts" })])).ops)
      .toEqual([op({ op: "reschedule_item", item_id: "Record the shorts", title: "Film the three shorts", rename: "Film the three shorts" })]);
    says(["Record the shorts"]);
    expect((await run([op({ title: "Record the shorts", due_date: "2027-01-15" })])).ops)
      .toEqual([op({ op: "reschedule_item", item_id: "Record the shorts", title: "Record the shorts", due_date: "2027-01-15" })]);
  });

  it("takes its pick along; a pick without a task of its own stays a pick, with the points in it: both under the new words", async () => {
    says(["Record the intro video"], ["Record the shorts"]);
    const { ops } = await run([
      op({ title: "Shoot the clip" }), op({ op: "plan_today", project_id: "", title: "Shoot the clip", occurred_on: "2027-02-02" }),
      op({ op: "plan_today", title: "Film the shorts", occurred_on: "2027-02-02", text: "Why a calendar\nWhat I dropped" }),
    ]);
    expect(ops).toEqual([
      op({ op: "reschedule_item", item_id: "Record the intro video", title: "Shoot the clip", rename: "Shoot the clip" }),
      op({ op: "plan_today", item_id: "Record the intro video", title: "Shoot the clip", rename: "Shoot the clip", occurred_on: "2027-02-02" }),
      op({ op: "plan_today", item_id: "Record the shorts", title: "Film the shorts", rename: "Film the shorts", occurred_on: "2027-02-02", text: "Why a calendar\nWhat I dropped" }),
    ]);
  });
});

describe("a receipt", () => {
  it("closes every task it finishes under the titles they have, each once in a debrief", async () => {
    says(["Record the intro video", "Edit the intro video", "Edit the intro video"], ["Edit the intro video"]);
    const { ops } = await run([
      op({ op: "log_done", title: "Recorded and cut the clip", confidence: "low", evidence: "it's all done" }), op({ op: "log_done", title: "Cut the clip" }),
    ]);
    expect(short(ops)).toEqual(["complete_item Record the intro video", "complete_item Edit the intro video", "log_done new: Cut the clip"]);
    expect(ops.slice(0, 2).map((o) => [o.title, o.rename, o.confidence, o.evidence])).toEqual([
      ["Record the intro video", undefined, "low", "it's all done"], ["Edit the intro video", undefined, "low", "it's all done"],
    ]);
  });

  it("stays a receipt when another card already closes that task", async () => {
    says(["Record the intro video"]);
    const ops = [op({ op: "complete_item", item_id: "Record the intro video" }), op({ op: "log_done", title: "Published the intro" })];
    expect((await run(ops)).ops).toEqual(ops);
  });
});

describe("a wrong join would hide work", () => {
  it("one old task comes back once: the second card stays a task of its own", async () => {
    says(["Record the shorts"], ["Record the shorts"]);
    const { ops } = await run([op({ title: "Film short 1", due_date: "2027-02-02" }), op({ title: "Film short 2", due_date: "2027-02-04" })]);
    expect(short(ops)).toEqual(["reschedule_item Record the shorts 2027-02-02", "create_item new: Film short 2 2027-02-04"]);
  });

  it("new work is never put on a task this debrief finishes, moves or lets go", async () => {
    says(["Record the intro video"], ["Record the intro video"], ["Edit the intro video"], ["Record the shorts"]);
    const { ops } = await run([
      op({ title: "Record video 2", due_date: "2027-02-03" }), op({ op: "log_done", title: "Recorded the intro" }),
      op({ op: "reschedule_item", item_id: "Edit the intro video", due_date: "2027-02-05" }), op({ title: "Cut video 2" }),
      op({ op: "drop_item", item_id: "Record the shorts" }), op({ title: "Film new shorts" }),
    ]);
    expect(short(ops)).toEqual([
      "create_item new: Record video 2 2027-02-03", "complete_item Record the intro video",
      "reschedule_item Edit the intro video 2027-02-05", "create_item new: Cut video 2",
      "drop_item Record the shorts", "create_item new: Film new shorts",
    ]);
  });

  it("a recording never turns into its publishing or its edit, nor a publishing into a recording; other work may become either", async () => {
    const make = task("Make the outro");
    says(["Record the intro video"], ["Publish the intro video"], ["Make the outro"]);
    const { ops } = await run([
      op({ title: "Publish the clip", due_date: "2027-02-05" }), op({ title: "Edit the shorts" }), op({ title: "Record the intro video again" }), op({ title: "Record the outro" }),
    ], [intro, shorts, out, make]);
    expect(short(ops)).toEqual([
      "create_item new: Publish the clip 2027-02-05", "create_item new: Edit the shorts", "create_item new: Record the intro video again", "reschedule_item Make the outro",
    ]);
  });

  it("the very same words need no judge: the open task is the one, also when the model names none", async () => {
    says([], []);
    const { ops } = await run([op({ title: "Record the intro video.", due_date: "2027-02-03" }), op({ title: "Record the shorts" })]);
    expect(short(ops)).toEqual(["reschedule_item Record the intro video 2027-02-03", "create_item new: Record the shorts"]);   // those were let go: that is for the model to say
  });

  it("a recording under a new name takes its publishing along, or that would no longer wait for it", async () => {
    says(["Record the intro video"]);
    const { ops } = await run([op({ title: "Record the calendar video", due_date: "2027-02-03", evidence: "tomorrow the calendar video" })], [intro, out]);
    expect(ops.map((o) => [o.op, o.item_id, o.rename, o.due_date, o.evidence])).toEqual([
      ["reschedule_item", "Record the intro video", "Record the calendar video", "2027-02-03", "tomorrow the calendar video"],
      ["reschedule_item", "Publish the intro video", "Publish the calendar video", "", ""],
    ]);
    says(["Record the intro video"], ["Publish the intro video"]);                        // they name it themselves: once is enough
    expect((await run([op({ title: "Record the calendar video" }), op({ title: "Post the calendar video" })], [intro, out])).ops.map((o) => o.rename)).toEqual(["Record the calendar video", "Post the calendar video"]);
  });

  it("only a recording or a publishing is asked about, and a receipt: an outline or a course there is no video", async () => {
    const other = [op({ title: "Outline the intro video" }), op({ title: "Edit the intro video", due_date: "2027-02-03" }), op({ op: "plan_today", title: "Watch the course on hooks" })];
    expect((await run(other)).ops).toEqual(other);
    expect(gemini).not.toHaveBeenCalled();
    says(["Edit the intro video"]);
    expect(short((await run([...other, op({ op: "log_done", title: "The intro video is cut" })])).ops).at(-1)).toBe("complete_item Edit the intro video");
  });

  it("a promise to someone stays its own task, and a new goal stays a goal", async () => {
    const own = [op({ title: "Send Sam the intro video", kind: "commitment", committed_to: "Sam" }), op({ title: "Three videos this month", kind: "goal" })];
    expect((await run(own)).ops).toEqual(own);
    expect(gemini).not.toHaveBeenCalled();
  });
});

it("runs beside the notes: they rewrite theirs and it joins its own, whichever ends first", async () => {
  vi.stubEnv("DEBRIEF_MODEL", "gemini-notes");
  const ops = [op({ op: "create_note", title: "Hooks", text: "short" }), op({ title: "Shoot the clip", due_date: "2027-02-03" })];
  says(["Record the intro video"]);
  const { becomes } = await matchSameWork(db([intro]), "pat", ctx, ops, "what was said");
  gemini.mockResolvedValueOnce({ text: '{"title":"Hooks","text":"all of it"}', usage: { provider: "gemini", model: "m", ms: 1 } });
  const notes = (await composeNotes(ops, "what was said", "2027-02-01", async () => null)).ops;
  expect(notes[0].text).toBe("all of it");
  expect(short(notes.flatMap((o) => becomes.get(o) ?? [o]))).toEqual(["create_note new: Hooks", "reschedule_item Record the intro video 2027-02-03"]);
});

describe("what is asked", () => {
  it("the order's project only, by its id or its name; its open tasks and those let go in the last 45 days, never a goal", async () => {
    says([], []);
    await run([
      op({ title: "Film the outro", due_date: "2027-02-04" }), op({ op: "plan_today", title: "Film the outro" }), op({ title: "Send the invoice", project_id: "northwind" }),
      op({ op: "log_done", project_id: "", new_project_name: "the channel", title: "Cut the outro" }), op({ op: "log_done", project_id: "", title: "Went for a run" }),
      op({ op: "log_progress", title: "Half of the script" }), op({ op: "plan_today", item_id: "Edit the intro video" }),
    ], [
      edit, task("let go 45 days ago", { status: "dropped", last_touched_at: "2026-12-18T10:00:00Z", started_at: "2026-12-01T10:00:00Z" }),
      task("let go 46 days ago", { status: "dropped", last_touched_at: "2026-12-17T10:00:00Z" }), task("done", { status: "done" }),
      task("a step", { parent_id: "Edit the intro video" }), task("the order", { kind: "goal", repeat: { every: 1, unit: "week" } }),
      task("a goal", { kind: "goal" }), task("a goal let go", { kind: "goal", status: "dropped" }),
      task("another project's", { project_id: "northwind" }), task("another person's", { user_id: "sam" }),
    ]);
    const { user, model } = gemini.mock.calls[0][0];
    const block = (name: string) => JSON.parse(user.match(new RegExp(`^${name}: (.*)$`, "m"))![1]);
    expect(block("CARDS")).toEqual([{ card: 1, type: "new", title: "Film the outro", planned: "2027-02-04" }, { card: 2, type: "done", title: "Cut the outro" }]);
    expect(block("TASKS")).toEqual([
      { id: "let go 45 days ago", title: "let go 45 days ago", planned: "", since: "2026-12-01", state: "let go 2026-12-18" },
      { id: "Edit the intro video", title: "Edit the intro video", planned: "", since: "2027-01-04", state: "open" },
    ]);
    expect(user).toContain("what was said");
    expect(model).toBe("gemini-3.8-flash");
  });

  it("nothing without an order, a card of its project, or a task there", async () => {
    const card = [op({ title: "Shoot the clip" })];
    expect(await run(card, undefined, { ...ctx, order: undefined })).toEqual({ ops: card, becomes: new Map(), dropped: [] });
    await run([op({ title: "Send the invoice", project_id: "northwind" }), op({ title: "Call the bank", project_id: "" })]);
    await run(card, []);
    expect(gemini).not.toHaveBeenCalled();
  });
});

describe("without a usable answer nothing is joined and the debrief goes on", () => {
  const card = [op({ title: "Shoot the clip", due_date: "2027-02-03" }), op({ op: "plan_today", title: "Shoot the clip" })];

  it("an id it was never given, or an answer that isn't one", async () => {
    says(["the order"]);
    expect((await run(card)).ops).toEqual(card);
    for (const text of ["not json", "{}", '{"cards":[{"card":"1","task_ids":"Record the intro video"}]}']) {
      gemini.mockResolvedValueOnce({ text, usage: { provider: "gemini", model: "m", ms: 1 } });
      const r = await run(card);
      expect(r.ops).toEqual(card);
      expect(r.error).toBeTruthy();
    }
  });

  it("an error, or no answer in time: no other model is asked", async () => {
    const down = { from: () => { throw new Error("the database is away"); } } as unknown as SupabaseClient;
    expect(await matchSameWork(down, "pat", ctx, card, "")).toEqual({ becomes: new Map(), dropped: [], error: "the database is away" });
    gemini.mockRejectedValueOnce(new Error("503"));
    expect(await run(card)).toMatchObject({ ops: card, error: expect.stringContaining("503") });
    vi.useFakeTimers();
    gemini.mockReturnValueOnce(new Promise(() => {}));
    const waiting = run(card);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await waiting).toMatchObject({ ops: card, error: "no answer in time" });
    expect(claude).not.toHaveBeenCalled();
  });
});
