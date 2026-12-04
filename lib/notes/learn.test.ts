import { describe, expect, it } from "vitest";
import { addToProfile, corrections } from "./learn";

describe("corrections", () => {
  it("finds a misheard term the edit fixed", () => {
    expect(corrections("I pushed the fix to get hub today", "I pushed the fix to GitHub today")).toEqual(["get hub => GitHub"]);
  });
  it("finds capitalisation fixes and a fixed last word (the judge drops ordinary words later)", () => {
    expect(corrections("ask pat about the jason", "Ask Pat about the JSON.")).toEqual([
      "ask => Ask", "pat => Pat", "jason => JSON",
    ]);
  });
  it("ignores added sentences and long rewrites", () => {
    expect(corrections("call the bank", "call the bank. Also email Ravi about the invoice")).toEqual([]);
    expect(corrections("we should do it soon", "this whole thing needs a completely different plan now")).toEqual([]);
  });
});

describe("addToProfile", () => {
  it("adds new terms once, ignoring case", () => {
    expect(addToProfile(["GitHub"], ["github", "Postgres", "Postgres"])).toEqual(["GitHub", "Postgres"]);
  });
});
