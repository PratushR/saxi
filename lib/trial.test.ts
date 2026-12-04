import { describe, expect, it } from "vitest";
import { endingSoon } from "./trial";

describe("a trial's last 3 days", () => {
  const now = new Date("2026-11-20T10:00:00Z");
  const at = (hours: number) => new Date(now.getTime() + hours * 3_600_000).toISOString();
  it("counts only the 3 days before the end", () => {
    expect(endingSoon(at(71), now)).toBe(at(71));
    expect(endingSoon(at(1), now)).toBe(at(1));
    expect(endingSoon(at(73), now)).toBeNull();          // more than 3 days left
    expect(endingSoon(at(-1), now)).toBeNull();          // already over
    expect(endingSoon(null, now)).toBeNull();            // no trial clock: the owner
  });
});
