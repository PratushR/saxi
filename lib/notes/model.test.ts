import { describe, expect, it } from "vitest";
import {
  archivedNotes, blankNote, connectionsOf, expired, fromRow, insertAt, isEmpty, linkedFrom, linkSuggestions, mapBranches, matchLine, merge, newNotes, notesIn,
  otherNotes, outline, recentNotes, relatedTo, resolveLink, search, shelves, threadsOf, trashedNotes, completeLink, typedLink,
  type Library, type Note, type NoteMeta, type Topic,
} from "./model";

const note = (id: string, fields: Partial<Note> = {}) =>
  blankNote(id, fields.created_at ?? `2026-10-11T0${id.length}:00:00Z`, { body: `${id} text`, ...fields });
const topic = (id: string, fields: Partial<Topic> = {}): Topic => ({
  id, kind: "topic", name: id, summary: "", sources: [], summary_at: null, archived: false, updated_at: "2026-10-01T00:00:00Z", ...fields,
});
const meta = (fields: Partial<NoteMeta>): NoteMeta => ({ topic_id: null, topic_by: "librarian", title: "", related: [], seen_at: "2026-10-11T00:00:00Z", ...fields });
const ids = (ns: Note[]) => ns.map((n) => n.id);

describe("what each screen lists", () => {
  const lib: Library = {
    notes: [
      note("fresh", { created_at: "2026-10-11T09:00:00Z", updated_at: "2026-10-11T09:00:00Z" }),
      note("rent", { title: "", body: "He agreed to 40k", updated_at: "2026-10-11T08:00:00Z" }),
      note("visit", { updated_at: "2026-10-10T08:00:00Z", body: "See [[Landlord call]]" }),
      note("plan", { updated_at: "2026-10-11T07:00:00Z" }),
      note("loose", { updated_at: "2026-10-09T08:00:00Z" }),
      note("old", { archived: true }),
      note("gone", { trashed_at: "2026-10-11T00:00:00Z", body: "milk" }),
    ],
    meta: new Map([
      ["rent", meta({ topic_id: "office", title: "Landlord call", related: ["visit", "gone"] })],
      ["visit", meta({ topic_id: "office" })],
      ["plan", meta({ topic_id: "northwind" })],
      ["loose", meta({ topic_id: "dropped" })],
      ["old", meta({})],
    ]),
    topics: [
      topic("office", { name: "Office search", summary: "Rent is **40k**" }),
      topic("northwind", { name: "Northwind" }),
      topic("dropped", { archived: true }),
      topic("hooks", { kind: "thread", name: "Hooks", sources: ["plan", "rent"] }),
    ],
  };

  it("puts notes the librarian hasn't read under New, and read ones without a topic under Other notes", () => {
    expect(ids(newNotes(lib))).toEqual(["fresh"]);
    expect(ids(otherNotes(lib))).toEqual(["loose"]);                   // its topic was archived
  });

  it("lists topics busiest first, and a thread's notes from its sources", () => {
    expect(shelves(lib).map((s) => [s.topic.id, s.count])).toEqual([["office", 2], ["northwind", 1]]);
    expect(shelves(lib, "thread").map((s) => s.topic.id)).toEqual(["hooks"]);
    expect(ids(notesIn(lib, lib.topics[3]))).toEqual(["rent", "plan"]);
    expect(threadsOf(lib, lib.notes[1]).map((t) => t.id)).toEqual(["hooks"]);
  });

  it("keeps Archive, Trash and recent apart", () => {
    expect(ids(archivedNotes(lib))).toEqual(["old"]);
    expect(ids(trashedNotes(lib))).toEqual(["gone"]);
    expect(ids(recentNotes(lib, 2))).toEqual(["fresh", "rent"]);
  });

  it("searches the librarian's titles and topic summaries, never the Trash", () => {
    expect(ids(search(lib, "landlord").notes)).toEqual(["rent", "visit"]);
    expect(search(lib, "40K").topics.map((t) => t.id)).toEqual(["office"]);
    expect(search(lib, "milk").notes).toEqual([]);
  });

  it("finds every word in any order, titles first, with the line that matched", () => {
    expect(ids(search(lib, "call  LANDLORD").notes)).toEqual(["rent", "visit"]);
    expect(ids(search(lib, "landlord milk").notes)).toEqual([]);
    expect(ids(search(lib, "text plan").notes)).toEqual(["plan"]);
    expect(matchLine("# Plan\n- [ ] ring the **landlord** today\nother", ["landlord"])).toBe("ring the landlord today");
    expect(matchLine("a landlord\nlandlord call here", ["call", "landlord"])).toBe("landlord call here");
    expect(matchLine("nothing", ["landlord"])).toBeNull();
    expect(matchLine(`${"x".repeat(100)} landlord ${"y".repeat(100)}`, ["landlord"])).toMatch(/^…x+ landlord y+…$/);
  });

  it("maps topics as a tree: a subtopic sits under its topic, sharing its colour, and a topic with only subtopics still shows", () => {
    const tree: Library = {
      ...lib,
      meta: new Map([...lib.meta, ["fresh", meta({ topic_id: "pricing" })]]),
      topics: [...lib.topics, topic("launch", { name: "Saxi Launch" }), topic("pricing", { name: "Pricing", parent_id: "launch" })],
    };
    const launch = mapBranches(tree).find((b) => b.name === "Saxi Launch")!;
    expect([launch.notes.length, launch.count, launch.subtopics.map((s) => [s.name, ids(s.notes), s.color])]).toEqual([0, 1, [["Pricing", ["fresh"], launch.color]]]);
    expect(mapBranches(tree).some((b) => b.name === "Pricing")).toBe(false);               // not a branch of its own any more
  });

  it("maps every live note: New, topics busiest first, threads, Other notes", () => {
    expect(mapBranches(lib).map((b) => [b.kind, b.name, ids(b.notes), b.color])).toEqual([
      ["new", "New", ["fresh"], 0],
      ["topic", "Office search", ["rent", "visit"], 2],
      ["topic", "Northwind", ["plan"], 1],
      ["thread", "Hooks", ["rent", "plan"], 0],
      ["other", "Other notes", ["loose"], 0],
    ]);
  });

  it("ties a note to its links, related notes (either way) and thread mates, live ones only", () => {
    const tie = (id: string) => connectionsOf(lib, lib.notes.find((n) => n.id === id)!).map((c) => [c.note.id, c.kind]);
    expect(tie("rent")).toEqual([["visit", "link"], ["plan", "thread"]]);      // "gone" is in the Trash
    expect(tie("visit")).toEqual([["rent", "link"]]);
    expect(tie("plan")).toEqual([["rent", "thread"]]);
  });

  it("follows [[links]] both ways and the librarian's related notes", () => {
    expect(resolveLink(lib, "landlord call")).toEqual({ note: lib.notes[1] });
    expect(resolveLink(lib, "Office search")).toEqual({ topic: lib.topics[0] });
    expect(resolveLink(lib, "nothing")).toBeNull();
    expect(ids(linkedFrom(lib, lib.notes[1]))).toEqual(["visit"]);
    expect(ids(relatedTo(lib, lib.notes[1]))).toEqual(["visit"]);     // the trashed one is left out
    expect(linkSuggestions(lib, "off", "x")).toEqual(["Office search"]);
    expect(linkSuggestions(lib, "lo", "rent")[0]).toBe("loose text");  // starts with what was typed: first
  });
});

describe("merge", () => {
  const old = note("a", { body: "old", updated_at: "2026-10-11T01:00:00Z" });
  const newer = note("a", { body: "new", updated_at: "2026-10-11T02:00:00Z" });

  it("keeps a local edit that is still waiting in the outbox", () => {
    expect(merge([old], [newer], new Set(["a"]))[0].body).toBe("old");
  });
  it("takes the server's newer copy otherwise", () => {
    expect(merge([old], [newer], new Set())[0].body).toBe("new");
  });
  it("drops a note deleted elsewhere, but not one still waiting to be sent", () => {
    expect(merge([old], [], new Set())).toEqual([]);
    expect(merge([old], [], new Set(["a"]))).toEqual([old]);
  });
});

describe("insertAt", () => {
  it("puts dictation at the cursor with the spaces it needs", () => {
    expect(insertAt("First. Last.", 6, 6, "Middle.")).toEqual({ value: "First. Middle. Last.", caret: 14 });
    expect(insertAt("ab", 1, 1, "x")).toEqual({ value: "a x b", caret: 3 });
  });
  it("replaces a selection, and adds nothing extra at the edges", () => {
    expect(insertAt("call Ravi now", 5, 9, "Priya")).toEqual({ value: "call Priya now", caret: 10 });
    expect(insertAt("", 0, 0, " Hello. ")).toEqual({ value: "Hello.", caret: 6 });
    expect(insertAt("line one\n", 9, 9, "line two")).toEqual({ value: "line one\nline two", caret: 17 });
  });
  it("keeps one-line fields on one line", () => {
    expect(insertAt("", 0, 0, "1. eggs\n2. bread", true).value).toBe("1. eggs 2. bread");
  });
});

describe("rules", () => {
  it("reads Postgres times in the phone's format and drops columns the app no longer uses", () => {
    const row = { ...note("a"), created_at: "2026-10-11 01:00:00+00", updated_at: "2026-10-11T02:00:00+00:00", color: "mint", labels: [] } as Note;
    const n = fromRow(row);
    expect([n.created_at, n.updated_at]).toEqual(["2026-10-11T01:00:00.000Z", "2026-10-11T02:00:00.000Z"]);
    expect("color" in n || "labels" in n).toBe(false);
  });
  it("treats a note with only spaces as empty", () => {
    expect(isEmpty({ title: " ", body: "\n " })).toBe(true);
  });
  it("empties the Trash after 30 days", () => {
    const now = new Date("2026-10-11T00:00:00Z");
    const notes = [note("a", { trashed_at: "2026-09-10T00:00:00Z" }), note("b", { trashed_at: "2026-09-12T00:00:00Z" })];
    expect(expired(notes, now).map((n) => n.id)).toEqual(["a"]);
  });
});

describe("[[ while typing", () => {
  it("finds a [[ being typed and completes it", () => {
    expect(typedLink("see [[Land", 10)).toBe("Land");
    expect(typedLink("see [[Land]] and", 16)).toBeNull();
    expect(typedLink("[[a\nb", 5)).toBeNull();
    expect(completeLink("see [[Land and more", 10, "Landlord call")).toEqual({ value: "see [[Landlord call]] and more", caret: 21 });
    expect(completeLink("see [[La]]!", 8, "Landlord call").value).toBe("see [[Landlord call]]!");
  });
});

describe("outline (subtopics, Upgrades C1)", () => {
  it("nests subtopics under their topic and counts their notes in it, busiest first", () => {
    const lib: Library = {
      notes: [note("a"), note("b"), note("c"), note("d"), note("e")],
      meta: new Map([["a", meta({ topic_id: "saxi" })], ["b", meta({ topic_id: "timeline" })], ["c", meta({ topic_id: "timeline" })],
        ["d", meta({ topic_id: "rdc" })], ["e", meta({ topic_id: "empty-sub" })]]),
      topics: [topic("saxi"), topic("timeline", { parent_id: "saxi" }), topic("rdc"), topic("empty-sub", { parent_id: "rdc", archived: true })],
    };
    const tree = outline(lib);
    expect(tree.map((o) => [o.topic.id, o.count])).toEqual([["saxi", 3], ["rdc", 1]]);
    expect(tree[0].subtopics.map((s) => s.topic.id)).toEqual(["timeline"]);
    expect(tree[0].notes.map((n) => n.id)).toEqual(["a"]);
    expect(tree[1].subtopics).toEqual([]);
  });
});
