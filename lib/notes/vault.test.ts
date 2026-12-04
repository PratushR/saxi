import { describe, expect, it } from "vitest";
import { blankNote, type Library, type NoteMeta, type Topic } from "./model";
import { vaultFiles } from "./vault";

const A = "6f1c2a9e-0b7d-4c3e-9a51-2d8f7e6b4c10";
const meta = (m: Partial<NoteMeta>): NoteMeta => ({ topic_id: null, topic_by: "librarian", title: "", related: [], seen_at: "2026-10-11T00:00:00Z", ...m });
const topic = (t: Partial<Topic>): Topic => ({ id: "t", kind: "topic", name: "Office search", summary: "", sources: [], summary_at: null, archived: false, updated_at: "", ...t });

describe("vaultFiles", () => {
  const lib: Library = {
    notes: [
      blankNote(A, "2026-10-01T10:00:00Z", { body: "He agreed to 40k" }),
      blankNote("b", "2026-10-02T10:00:00Z", { title: "Rent: budget?", body: "Max 45k" }),
      blankNote("c", "2026-10-03T10:00:00Z", { title: "Loose idea", body: "---\ntags: [x]\n---\nOwn front matter" }),
      blankNote("d", "2026-10-04T10:00:00Z", { title: "Old", body: "done", archived: true }),
      blankNote("e", "2026-10-05T10:00:00Z", { title: "Gone", body: "x", trashed_at: "2026-10-06T00:00:00Z" }),
    ],
    meta: new Map([
      [A, meta({ topic_id: "t", title: "Landlord call", related: ["b"] })],
      ["b", meta({ topic_id: "t", related: [A] })],
      ["c", meta({})],
      ["d", meta({})],
    ]),
    topics: [topic({ summary: `**Settled**\n- Rent is 40k ([Landlord call](note:${A}))` }), topic({ id: "h", kind: "thread", name: "Rent", sources: [A, "b"] })],
  };
  const files = Object.fromEntries(vaultFiles(lib).map((f) => [f.path, f.text]));

  it("puts notes in topic folders with a topic note that links them, and the rest at the top or in Archive", () => {
    expect(Object.keys(files).sort()).toEqual([
      "Archive/Old.md", "Loose idea.md", "Office search/Landlord call.md", "Office search/Office search.md",
      "Office search/Rent budget.md", "Threads/Rent.md",
    ]);
    expect(files["Office search/Office search.md"]).toBe(
      "**Settled**\n\n- Rent is 40k ([[Landlord call]])\n\n## Notes\n\n- [[Rent budget]]\n- [[Landlord call]]\n");
    expect(files["Threads/Rent.md"]).toContain("- [[Landlord call]]");
  });

  it("keeps a note's text unchanged under a small front matter, or its own", () => {
    expect(files["Office search/Landlord call.md"]).toBe(
      '---\ntopic: "[[Office search]]"\nrelated: ["[[Rent budget]]"]\ncreated: 2026-10-01\n---\nHe agreed to 40k');
    expect(files["Loose idea.md"]).toBe("---\ntags: [x]\n---\nOwn front matter");
  });
});
