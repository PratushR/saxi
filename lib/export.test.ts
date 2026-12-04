import { describe, expect, it } from "vitest";
import { ledgerMarkdown } from "./export";

describe("ledgerMarkdown", () => {
  it("writes open tasks, then each day newest first with its summary, time and ledger lines", () => {
    const md = ledgerMarkdown({
      exportedOn: "2026-10-13",
      projects: [{ id: "p", name: "Northwind GTM pipeline" }],
      open: [{ title: "Send demo video", project_id: "p", due_date: "2026-10-15", kind: "commitment", committed_to: "the client" }],
      events: [
        { occurred_on: "2026-10-12", type: "done", text: "Shipped the scoring step", project_id: "p", meta: null },
        { occurred_on: "2026-10-12", type: "pushed", text: "Write launch post", project_id: null, meta: { from: "2026-10-12", to: "2026-10-15" } },
        { occurred_on: "2026-10-10", type: "decision", text: "Stay on Trello", project_id: null, meta: { why: "it works", reopen_if: "file limits bite" } },
      ],
      entries: [
        { entry_day: "2026-10-12", summary: "Shipped scoring.\nMoved the post.", status: "applied" },
        { entry_day: "2026-10-12", summary: "Not applied", status: "needs_review" },
      ],
      tracked: new Map([["2026-10-12", [["p", 3 * 3600], ["", 600]] as [string, number][]]]),
    });
    expect(md).toBe([
      "# Saxi ledger", "", "Exported Tue 13 Oct 2026. Transcripts, summaries and tasks in this file were written by AI from what you said.", "",
      "## Open tasks", "", "- [ ] Send demo video · Northwind GTM pipeline · due 2026-10-15 · promise to the client", "",
      "## Mon 12 Oct 2026", "",
      "> Shipped scoring. Moved the post.", "",
      "- Time tracked: 3h 10m (Northwind GTM pipeline 3h 00m, No project 10m)",
      "- Done: Shipped the scoring step · Northwind GTM pipeline",
      "- Moved: Write launch post → 2026-10-15",
      "",
      "## Sat 10 Oct 2026", "",
      "- Decided: Stay on Trello (because it works; reopen if file limits bite)",
      "",
    ].join("\n"));
  });
});
