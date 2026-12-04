import { describe, expect, it } from "vitest";
import { briefBlock, briefSection, FILING } from "./brief";

const brief = `# Pat

## Who he is
Runs a small AI consultancy.

## How to file his time
- Health reading → no project
- Sam's work → Northwind GTM pipeline

## Patterns
Sundays off.`;

describe("brief", () => {
  it("finds a section by its heading, up to the next one", () => {
    expect(briefSection(brief, FILING)).toBe("- Health reading → no project\n- Sam's work → Northwind GTM pipeline");
    expect(briefSection(brief, "who he is")).toBe("Runs a small AI consultancy.");
    expect(briefSection(brief, "Missing")).toBe("");
    expect(briefSection(null, FILING)).toBe("");
  });
  it("says when there's no brief yet", () => {
    expect(briefBlock("")).toMatch(/\(none yet\)$/);
    expect(briefBlock(brief)).toContain("## Patterns");
  });
});
