import { describe, expect, it } from "vitest";
import { tidyTables } from "./tables";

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
