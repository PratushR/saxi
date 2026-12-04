import { describe, expect, it } from "vitest";
import type { Op } from "@/lib/extraction/schema";
import { composeMessage, noteTail } from "./compose";

const op = (fields: Partial<Op>): Op => ({
  op: "create_note", item_id: "", project_id: "", new_project_name: "", note_id: "", title: "", text: "", kind: "none",
  due_date: "", committed_to: "", reopen_if: "", why: "", occurred_on: "", confidence: "high", evidence: "", ...fields,
} as Op);

describe("the note writer's input", () => {
  it("gives the end of a long note from a paragraph, never mid-sentence", () => {
    const body = `${"First part. ".repeat(100)}\n\nSecond part starts here. ${"more ".repeat(150)}`;
    const tail = noteTail(body, 1000);
    expect(tail.startsWith("Second part starts here.")).toBe(true);
    expect(noteTail("short", 1000)).toBe("short");
  });

  it("says what kind of note it is and what else the recording filed", () => {
    const add = op({ op: "append_to_note", note_id: "n1", title: "Groceries", text: "milk" });
    const task = op({ op: "create_item", title: "Call Sam" });
    const msg = composeMessage("2026-10-18", add, [add, task], "buy milk and call Sam", "- [ ] eggs");
    expect(msg).toContain('ADD TO THIS NOTE: "Groceries" (a checklist)');
    expect(msg).toContain("create_item: Call Sam");
    expect(msg).not.toContain("note: Groceries");
    expect(composeMessage("2026-10-18", op({ title: "Mindset" }), [], "t", null)).toContain('A NEW NOTE. Working title: "Mindset"');
  });
});
