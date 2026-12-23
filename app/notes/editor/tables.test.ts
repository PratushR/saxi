import { history, undo } from "@codemirror/commands";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { cellEnd, reshapeSoon, tidyTables } from "./tables";

describe("tidyTables", () => {
  it("joins a cell's line breaks back into its row and puts a blank line before the table", () => {
    const pasted = [
      "Weekly roadmap",
      "| Phase | Deliverables |",
      "|---|---|",
      "| Foundation | • ICP locked down.",
      "• Schedule mapped. |",
      "| Production | • Record 3 videos.",
      "• Upload them. |",
      "Guardrails",
      "",
      "After the table.",
    ].join("\n");
    expect(tidyTables(pasted)).toBe([
      "Weekly roadmap",
      "",
      "| Phase | Deliverables |",
      "|---|---|",
      "| Foundation | • ICP locked down. • Schedule mapped. |",
      "| Production | • Record 3 videos. • Upload them. |",
      "",
      "Guardrails",
      "",
      "After the table.",
    ].join("\n"));
  });

  it("leaves a well-formed table and text without tables alone", () => {
    const table = "Intro\n\n| a | b |\n| :-- | --: |\n| 1 | 2 |";
    expect(tidyTables(table)).toBe(table);
    expect(tidyTables("Just | a pipe\nand text")).toBe("Just | a pipe\nand text");
  });
});

describe("cellEnd", () => {
  it("is after the cell's words, in an empty cell, with an escaped pipe and without outer pipes", () => {
    const upTo = (row: string, cell: number) => row.slice(0, cellEnd(row, cell));
    expect(upTo("| a | b |", 1)).toBe("| a | b");
    expect(upTo("| a |  |", 1)).toBe("| a | ");
    expect(upTo("| a \\| b | c |", 0)).toBe("| a \\| b");
    expect(upTo("a | b", 0)).toBe("a");
  });
});

describe("reshapeSoon", () => {
  it("shapes an answer a tick after it lands, and one Undo gives it back as it came", async () => {
    const raw = "The Offer\n * Price: one number\n * Length: one page\n";
    let state = EditorState.create({ extensions: [history()] });
    const view = { get state() { return state; }, composing: false, dispatch: (tr: TransactionSpec) => { state = state.update(tr).state; } };
    view.dispatch({ changes: { from: 0, insert: raw }, userEvent: "input.type" });
    reshapeSoon(view as unknown as EditorView, 0, raw);
    expect(state.doc.toString()).toBe(raw);
    await new Promise((r) => setTimeout(r));
    expect(state.doc.toString()).toBe("## The Offer\n\n- **Price:** one number\n- **Length:** one page\n");
    undo({ state, dispatch: (tr) => { state = tr.state; } });
    expect(state.doc.toString()).toBe(raw);
  });
});
