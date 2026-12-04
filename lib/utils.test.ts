import { describe, expect, it } from "vitest";
import { isUnder } from "./utils";

describe("isUnder (which tab is active)", () => {
  it("matches the path itself and anything below it", () => {
    expect(isUnder("/time", "/time")).toBe(true);
    expect(isUnder("/entries/abc", "/entries")).toBe(true);
  });
  it("does not light up Time on Sakshi's /timeline", () => expect(isUnder("/timeline", "/time")).toBe(false));
});
