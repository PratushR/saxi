import { describe, expect, it } from "vitest";
import { crossing, markInner, SRI_YANTRA, triangle, yantraParts } from "./geometry";

// Chiodo's conditions for a concurrent Sri Yantra (C. R. Math. 359 (2021) 377-397); t1..t9 as in geometry.ts.
const t = (i: number) => SRI_YANTRA[i - 1];
const leg = (i: number, y: number) => { const [b, a, w] = t(i); return (w * (y - a)) / (b - a); };

describe("Sri Yantra", () => {
  it("(i) t3 and t7 sit in the circle: corners and apex on it", () => {
    for (const i of [3, 7]) {
      const [b, a, w] = t(i);
      expect(Math.hypot(w, b)).toBeCloseTo(1, 8);
      expect(Math.abs(a)).toBeCloseTo(1, 8);
    }
  });

  it("(ii) seven apexes sit on the midpoint of another triangle's base", () => {
    for (const [apex, base] of [[8, 1], [6, 2], [9, 3], [1, 6], [5, 7], [4, 8], [2, 9]]) {
      expect(t(apex)[1]).toBeCloseTo(t(base)[0], 8);
    }
  });

  it("(iii) twelve three-line crossings meet at one point", () => {
    const triples = [[1, 2, 7], [2, 3, 7], [1, 3, 8], [1, 4, 6], [1, 5, 9], [4, 6, 9], [2, 7, 9], [3, 7, 8], [3, 8, 9], [4, 4, 8], [5, 5, 6], [2, 6, 6]];
    for (const [down, base, up] of triples) {
      const y = t(base)[0];
      expect(Math.abs(leg(down, y) - leg(up, y))).toBeLessThan(1e-8);
    }
  });

  it("keeps every tip inside the circle", () => {
    for (const [b, , w] of SRI_YANTRA) expect(Math.hypot(w, b)).toBeLessThanOrEqual(1 + 1e-9);
  });

  it("comes apart into the opening's layers: the circle, the 9 triangles (5 down, 4 up), the eye", () => {
    const parts = yantraParts();
    const count = (s: string) => (s.match(/<polygon/g) ?? []).length;
    expect(count(parts.triangles)).toBe(9);
    expect(count(/class="sy syd">.*?<\/g>/.exec(parts.triangles)![0])).toBe(5);
    expect(parts.ring).toContain("<circle");
    expect(parts.eye).toContain('class="eye"');
    expect(markInner("yantra", "y", 176)).toBe(parts.ring + parts.triangles + parts.eye);
  });
});

describe("the star", () => {
  it("draws equilateral triangles on the circle", () => {
    for (const up of [true, false]) {
      const pts = triangle(74, up).split(" ").map((p) => p.split(",").map(Number));
      for (const [x, y] of pts) expect(Math.hypot(x - 100, y - 100)).toBeCloseTo(74, 1);
    }
  });

  it("weaves at points that lie on both triangles", () => {
    const [x, y] = crossing(74, 0);
    const [[ax, ay], [bx, by]] = triangle(74, true).split(" ").map((p) => p.split(",").map(Number));   // apex, lower right
    const onUp = (x - ax) * (by - ay) - (y - ay) * (bx - ax);
    expect(Math.abs(onUp) / Math.hypot(bx - ax, by - ay)).toBeLessThan(0.05);
  });

  it("gives every mark its own weave mask", () => {
    expect(markInner("sakshi", "a1", 144)).toContain('<mask id="a1"');
    expect(markInner("sakshi", "a1", 144)).toContain('mask="url(#a1)"');
    expect(markInner("line", "a1", 24)).not.toContain("mask");
  });

  it("keeps the construction circles on the app icon only", () => {
    expect(markInner("sakshi", "a1", 512)).toContain('class="cons"');
    expect(markInner("star", "a1", 150)).not.toContain("cons");
  });
});
