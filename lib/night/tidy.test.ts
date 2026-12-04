import { describe, expect, it } from "vitest";
import { emptyTopics, overlap } from "./tidy";

const t = (id: string, notes: number, extra: Partial<{ kind: string; archived: boolean; parent_id: string | null; sources: string[]; archived_sources: string[] }> = {}) =>
  ({ id, kind: "topic", archived: false, parent_id: null, notes, sources: [], archived_sources: [], ...extra });

describe("emptyTopics", () => {
  it("finds topics with no live note, counting their subtopics", () => {
    expect(emptyTopics([
      t("lead-engine", 0),                                   // only archived notes left
      t("saxi", 0), t("timeline", 4, { parent_id: "saxi" }), // a parent whose notes sit in a subtopic
      t("old", 0, { archived: true }),                       // already archived
      t("reporting", 2),                                     // too small, but the librarian's call (refile or unfile)
    ])).toEqual(["lead-engine"]);
  });
  it("counts a thread's sources that aren't archived", () => {
    expect(emptyTopics([
      t("gone", 0, { kind: "thread", sources: ["a", "b"], archived_sources: ["a", "b"] }),
      t("alive", 0, { kind: "thread", sources: ["a", "c"], archived_sources: ["a"] }),
    ])).toEqual(["gone"]);
  });
});

describe("overlap", () => {
  it("is high for the same thing said twice and low for different subjects", () => {
    const typed = "Garden plan: tomatoes along the south fence, basil between them, carrots in the raised bed, compost before March.";
    const dictated = "um so the garden plan, tomatoes go along the south fence and basil between them, carrots in the raised bed, compost before March";
    expect(overlap(typed, dictated)).toBeGreaterThan(0.8);
    expect(overlap(typed, "Goa trip: flights twelve to nineteen January, Priya joins, book the beach hut in Palolem.")).toBeLessThan(0.2);
  });
});
