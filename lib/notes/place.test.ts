import { describe, expect, it } from "vitest";
import { parsePlace, placeUrl, type Place } from "./place";

describe("place", () => {
  it("round-trips every screen through the address", () => {
    const places: Place[] = [
      { kind: "home" }, { kind: "topics" }, { kind: "new" }, { kind: "other" }, { kind: "archive" }, { kind: "trash" },
      { kind: "search" }, { kind: "topic", id: "t1" }, { kind: "note", id: "n1" }, { kind: "note", id: "n1", edit: true },
    ];
    for (const p of places) expect(parsePlace(placeUrl(p).replace("/notes", ""))).toEqual(p);
  });

  it("falls back to Home for anything it doesn't know", () => {
    expect(parsePlace("?p=topic")).toEqual({ kind: "home" });
    expect(parsePlace("?p=nope&id=1")).toEqual({ kind: "home" });
    expect(parsePlace("")).toEqual({ kind: "home" });
  });
});
