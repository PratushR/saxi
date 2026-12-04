import { describe, expect, it } from "vitest";
import { askKey, NewAsk } from "./asks";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

describe("librarian asks", () => {
  it("keys one change the same way every time, so a no stays a no", () => {
    expect(askKey({ op: { op: "merge", from: A, into: B } })).toBe(`merge:${A}:${B}`);
    expect(askKey(NewAsk.parse({ area: "projects", question: "Archive Office space search?", op: { op: "archive_project", project: A } }))).toBe(`archive_project:${A}`);
    expect(askKey(NewAsk.parse({ area: "notes", question: "Rename Plans to Week Plans?", op: { op: "topic", ref: "t", id: A, name: "Week Plans" } }))).toBe(`rename_topic:${A}:week plans`);
  });
  it("only asks about what needs a yes; note merges happen on their own (his note of 9 Nov)", () => {
    expect(NewAsk.safeParse({ area: "notes", question: "Archive this note?", op: { op: "archive", note_id: A } }).success).toBe(true);
    expect(NewAsk.safeParse({ area: "notes", question: "Merge these two?", op: { op: "merge", from: A, into: B } }).success).toBe(false);
    expect(NewAsk.safeParse({ area: "notes", question: "Title this note?", op: { op: "title", note_id: A, title: "x" } }).success).toBe(false);
    expect(NewAsk.safeParse({ area: "notes", question: "New topic?", op: { op: "topic", ref: "t", name: "New" } }).success).toBe(false);
    expect(NewAsk.safeParse({ area: "projects", question: "Merge?", op: { op: "merge", from: A, into: B } }).success).toBe(false);
  });
});
