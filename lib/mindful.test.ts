import { describe, expect, it } from "vitest";
import { mindfulOrder, SHORT } from "./mindful";

describe("mindfulOrder", () => {
  it("shows every line once, in an order the recording's id sets and keeps", () => {
    const a = mindfulOrder("1f0c2d3e-0000-4000-8000-000000000001");
    expect(new Set(a).size).toBe(a.length);
    expect(mindfulOrder("1f0c2d3e-0000-4000-8000-000000000001")).toEqual(a);
    expect(mindfulOrder("1f0c2d3e-0000-4000-8000-000000000002")).not.toEqual(a);
  });

  it("opens differently from wait to wait, not always on the breath", () => {
    const firsts = new Set(Array.from({ length: 30 }, (_, i) => mindfulOrder(crypto.randomUUID() + i)[0]));
    expect(firsts.size).toBeGreaterThanOrEqual(10);
  });

  it("never uses the words the app avoids", () => {
    const words = [...mindfulOrder("x"), ...SHORT].join(" ").toLowerCase();
    for (const w of ["overdue", "failed", "missed", "streak", "transcrib"]) expect(words).not.toContain(w);
  });
});
