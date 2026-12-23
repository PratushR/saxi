import { describe, expect, it } from "vitest";
import type { Op } from "@/lib/extraction/schema";
import { score } from "./match";

const op = (o: Partial<Op>): Op => ({
  op: "log_done", item_id: "", note_id: "", project_id: "", new_project_name: "", kind: "none", title: "", text: "",
  due_date: "", occurred_on: "", committed_to: "", why: "", reopen_if: "", confidence: "high", evidence: "", ...o,
});

describe("score", () => {
  it("gives a specific expectation priority over a loose one", () => {
    const ops = [op({ op: "create_item", due_date: "2026-10-15", kind: "commitment" }), op({ op: "create_item" })];
    const r = score([{ op: "create_item" }, { op: "create_item", due_date: "2026-10-15" }], [], ops);
    expect(r.passed).toBe(2);
    expect(r.missing).toEqual([]);
  });

  it("counts a missing op and a broken forbid rule as misses", () => {
    const ops = [op({ op: "create_item", title: "Deploy scoring step" })];
    const r = score([{ op: "complete_item", item_id: "x" }], [{ op: "create_item", title_like: "deploy" }], ops);
    expect(r).toMatchObject({ passed: 0, total: 2 });
    expect(r.violations).toHaveLength(1);
  });

  it("scores questions by regular expression, and a pick by what its text holds", () => {
    const ops = [op({ op: "plan_today", text: "Calendar lies\nTwo lists" })];
    const r = score([{ op: "plan_today", text_matches: "calendar[^]*two lists" }, { op: "plan_today", text: "" }], [], ops,
      ["Which project is it?"], ["which PROJECT", "points of"], ["\\bmove\\b", "project"]);
    expect(r).toMatchObject({ passed: 3, total: 6, notAsked: ["points of"], wronglyAsked: ["project"] });
    expect(r.missing).toEqual([{ op: "plan_today", text: "" }]);
  });
});
