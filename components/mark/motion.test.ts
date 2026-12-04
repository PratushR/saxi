import { describe, expect, it } from "vitest";
import { rest, restAt, settleFrom, settleStep, swing } from "./motion";

// The two triangles line up as one at a relative turn of 60° (mod 120); that reads as a ▶ play button.
const apart = (a: number, b: number) => { const d = (((a - b) % 120) + 120) % 120; return Math.min(d, 120 - d); };

describe("motion", () => {
  it("swing never lines the triangles up as one", () => {
    for (const amp of [9, 20]) {
      const m = rest();
      let worst = 0;
      for (let i = 0; i < 600; i++) { swing(m, 1 / 60, amp); worst = Math.max(worst, apart(m.a, m.b)); }
      expect(worst).toBeLessThan(45);
    }
  });

  it("comes to rest on the next 120° in the way it was turning", () => {
    expect(restAt(10, 1)).toBe(120);
    expect(restAt(115, 1)).toBe(240);       // too close: one more step rather than a jerk
    expect(restAt(-10, -1)).toBe(-120);
    expect(restAt(240, 1)).toBe(360);
  });

  it("a settle lands exactly on the star", () => {
    const m = rest();
    for (let i = 0; i < 97; i++) swing(m, 1 / 60, 20);
    const s = settleFrom(m, 1, 1);
    expect(settleStep(m, s, s.ms / 2)).toBe(false);
    expect(settleStep(m, s, s.ms)).toBe(true);
    for (const angle of [m.a, m.b]) expect(Math.abs(angle % 120)).toBe(0);
  });
});
