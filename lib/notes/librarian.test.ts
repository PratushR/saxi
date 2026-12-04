import { describe, expect, it } from "vitest";
import { asksFirst, describePlan, fillerDropped, formatProblem, Plan, shape, shownTitle, tidyLines } from "./librarian";

describe("formatProblem: filler and stumbles may go (his yes, 31 Oct)", () => {
  const said = "so um basically my face cam becomes the becomes the a small window, you know, like in the the corner";
  it("lets filler and repeated words out, and counts them", () => {
    const clean = "So my face cam becomes the a small window, in the corner.";
    expect(formatProblem(said, clean)).toBeNull();
    expect(fillerDropped(said, clean)).toBe(8);   // um, basically, "becomes the", "you know", like, the
  });
  it("still refuses a word that isn't filler, or one added", () => {
    expect(formatProblem(said, "So my face cam becomes the a small window, in the the.")).toMatch(/words differ/);
    // a false start ("the" before "a") isn't a repeat: it stays
    expect(formatProblem(said, "So my face cam becomes a small window, you know, like in the the corner"))
      .toMatch(/word 8: "the becomes the a small window" became "a small window you know like"/);
    expect(formatProblem("call sam", "call sam today")).toMatch(/words differ/);
  });
  it("sees a repeat with filler in between", () => {
    expect(formatProblem("this is my like my second brain", "This is my second brain.")).toBeNull();
    expect(formatProblem("increasing the increasing the reading speed", "increasing the reading speed")).toBeNull();
    expect(formatProblem("in parallel. I mean, I haven't done it", "in parallel. I haven't done it")).toBeNull();
    expect(formatProblem("in parallel. I mean, I haven't done it", "in parallel. I mean, I haven't done it")).toBeNull();
  });
  it("keeps filler he kept: nothing has to go", () => {
    expect(formatProblem(said, said)).toBeNull();
    expect(fillerDropped(said, said)).toBe(0);
  });
});

describe("formatProblem (a format keeps every word)", () => {
  const ramble = "so the pricing is 9 dollars a month. first the trial, then standard, then pro. i want it simple";
  const shaped = "## Pricing\n\nSo the pricing is **9 dollars** a month.\n\n1. First the trial,\n2. then standard,\n3. then pro.\n\n*I want it simple.*";
  it("lets headings, bold, italics, lists and spacing through", () => {
    expect(formatProblem(ramble, shaped)).toBeNull();
    expect(shape(shaped)).toBe("1 heading · 3 list items · 3 paragraphs");
  });
  it("refuses a dropped, changed or moved word", () => {
    expect(formatProblem(ramble, shaped.replace(" a month", ""))).toMatch(/words differ at word 7/);
    expect(formatProblem(ramble, shaped.replace("simple", "clean"))).toMatch(/"simple" became "clean"/);
    expect(formatProblem(ramble, shaped.replace("then standard,\n3. then pro.", "then pro,\n3. then standard."))).toMatch(/words differ/);
  });
  it("refuses turning his line into a heading (its words leave the body)", () => {
    expect(formatProblem("Pricing\nnine dollars", "## Pricing\n\nnine dollars")).toMatch(/words differ/);
  });
  it("keeps his headings and checkboxes", () => {
    expect(formatProblem("## Plan\nship it", "ship it")).toMatch(/his heading "plan" is gone/);
    expect(formatProblem("- [x] call Sam\n- [ ] email", "- call Sam\n- email")).toBe("his checkboxes changed");
    expect(formatProblem("- [x] call Sam", "- [x] **call Sam**")).toBeNull();
  });
  it("keeps added headings short", () => {
    expect(formatProblem("ok", "## One two three four five six seven eight nine\n\nok")).toMatch(/longer than 8 words/);
  });
});

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const T = "33333333-3333-4333-8333-333333333333";
const meta = { workflow: "note-lib.v1", model: "claude-opus-5-5" };

describe("shownTitle", () => {
  it("is his title, else the librarian's, else the first line", () => {
    expect(shownTitle({ title: " Mine ", body: "x" }, { title: "Lib" })).toBe("Mine");
    expect(shownTitle({ title: "", body: "x" }, { title: "Lib" })).toBe("Lib");
    expect(shownTitle({ title: "", body: "\n  first line \nsecond" }, null)).toBe("first line");
    expect(shownTitle({ title: "", body: "\n- [ ] milk\n- [ ] eggs" })).toBe("milk");          // Markdown marks dropped
    expect(shownTitle({ title: "", body: "## Plan\nmore" })).toBe("Plan");
    expect(shownTitle({ title: "", body: "" })).toBe("");
  });
});

describe("Plan", () => {
  it("accepts topics by ref and fills in the kind", () => {
    const p = Plan.parse({ meta, ops: [
      { op: "topic", ref: "t1", name: "Office search", summary: "- rent 40k" },
      { op: "file", note_id: A, topic: "t1" },
      { op: "file", note_id: B, topic: T },
      { op: "seen", note_ids: [A, B] },
    ] });
    expect(p.ops[0]).toMatchObject({ kind: "topic" });
  });

  it("refuses a ref nobody made, a self-link and a self-merge", () => {
    const r = Plan.safeParse({ meta, ops: [
      { op: "file", note_id: A, topic: "t9" },
      { op: "link", a: A, b: A },
      { op: "merge", into: B, from: B },
    ] });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.path[1])).toEqual([0, 1, 2]);
  });

  it("refuses an op it doesn't know", () => {
    expect(Plan.safeParse({ meta, ops: [{ op: "rewrite", note_id: A }] }).success).toBe(false);
  });
});

describe("describePlan / asksFirst", () => {
  const note = (id: string) => (id === A ? "Landlord call" : "Podcast slot");
  const topic = (id: string) => (id === T ? "Northwind" : "?");

  it("puts the plan in plain words, grouped and counted", () => {
    const p = Plan.parse({ meta, ops: [
      { op: "topic", ref: "t1", name: "Office search", summary: "- a\n- b", sources: [A] },
      { op: "topic", ref: "t2", id: T, name: "Clients" },
      { op: "title", note_id: A, title: "Landlord call: deposit" },
      { op: "file", note_id: A, topic: "t1" },
      { op: "link", a: A, b: B, why: "same week" },
      { op: "merge", into: A, from: B },
    ] });
    expect(describePlan(p, note, topic)).toEqual([
      "Topics · 2",
      '  new topic "Office search" · summary (2 lines, 1 notes cited)',
      '  rename "Northwind" to topic "Clients"',
      "Title · 1",
      '  "Landlord call" → Landlord call: deposit',
      "File · 1",
      '  "Landlord call" → Office search',
      "Link · 1",
      '  "Landlord call" ↔ "Podcast slot" (same week)',
      "Merge (Keep / Undo on Wednesday's card) · 1",
      '  "Podcast slot" into "Landlord call", every word kept; the copy goes to Trash',
    ]);
    expect(asksFirst(p, topic)).toBe(true);                         // the rename asks; the merge doesn't
    expect(asksFirst({ ...p, ops: p.ops.filter((o) => o.op !== "topic") }, topic)).toBe(false);
  });

  it("doesn't ask when the plan only titles, files, links and summarises", () => {
    const p = Plan.parse({ meta, ops: [
      { op: "topic", ref: "t", id: T, name: "Northwind", summary: "x" },
      { op: "title", note_id: A, title: "x" },
      { op: "link", a: A, b: B },
    ] });
    expect(asksFirst(p, topic)).toBe(false);
  });
});

describe("tidyLines", () => {
  it("says what a tidy did in sentences, with names from its plan", () => {
    const plan = Plan.parse({ meta, ops: [
      { op: "topic", ref: "s", name: "Sakshi", summary: "x" },
      { op: "file", note_id: A, topic: "s" }, { op: "file", note_id: B, topic: T },
      { op: "archive_topic", topic: T },
    ] });
    expect(tidyLines(plan, { titled: 5, filed: 2, linked: 1, summaries: 1, topics_archived: 1, seen: 6 }, (id) => (id === T ? "Northwind" : id))).toEqual([
      "Gave titles to 5 notes",
      "Put 2 notes into Sakshi (1), Northwind (1)",
      "Linked 1 pair of related notes",
      "Wrote the summary for Sakshi",
      "Archived 1 topic with too few notes: Northwind",
    ]);
  });
});

describe("subtopics in a plan (Upgrades C1)", () => {
  const meta = { workflow: "note-lib.v3", model: "test" };
  const ok = (ops: unknown[]) => Plan.safeParse({ meta, ops }).success;
  it("takes a parent made earlier in the plan, or a topic id", () => {
    expect(ok([{ op: "topic", ref: "saxi", name: "Saxi" }, { op: "topic", ref: "tl", name: "Timeline", parent: "saxi" }])).toBe(true);
    expect(ok([{ op: "topic", ref: "tl", name: "Timeline", parent: "6f1c0c7e-0f5a-4a4e-9a51-1d4b6b0a9a01" }])).toBe(true);
  });
  it("refuses a parent made later, a thread as a subtopic, and a topic under itself", () => {
    expect(ok([{ op: "topic", ref: "tl", name: "Timeline", parent: "saxi" }, { op: "topic", ref: "saxi", name: "Saxi" }])).toBe(false);
    expect(ok([{ op: "topic", ref: "saxi", name: "Saxi" }, { op: "topic", ref: "th", kind: "thread", name: "A thread", parent: "saxi" }])).toBe(false);
    expect(ok([{ op: "topic", ref: "saxi", name: "Saxi", parent: "saxi" }])).toBe(false);
  });
});
