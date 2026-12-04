import { describe, expect, it } from "vitest";
import { dropGaps, itemAt, listItems, moveItem, shiftItem } from "./outline";

const move = (doc: string, line: number, at: number, depth: number) => moveItem(doc, itemAt(listItems(doc), line), at, depth)?.text ?? null;
const shift = (doc: string, line: number, how: "up" | "down" | "in" | "out") => {
  const r = shiftItem(doc, line, how);
  return r && r !== "stay" ? r.text : r;
};

describe("list items", () => {
  it("reads nesting, marks and blocks the way the editor's parser does", () => {
    const items = listItems("Intro\n- a\n- b\n\t- b1\n\t- b2\n- [ ] c\n\n1. one\n2) two");
    expect(items.map((i) => [i.first, i.last, i.depth, i.mark, i.ordered])).toEqual([
      [2, 2, 0, "-", false], [3, 5, 0, "-", false], [4, 4, 1, "-", false], [5, 5, 1, "-", false], [6, 6, 0, "-", false],
      [8, 8, 0, "1.", true], [9, 9, 0, "2)", true],
    ]);
    expect(items[3].parent).toBe(1);
    expect(itemAt(items, 4)).toBe(2);
    expect(itemAt(items, 1)).toBe(-1);
    // A tab is 4 columns: under "  - b1" (text at column 4) it nests one level deeper.
    expect(listItems("- b\n  - b1\n\t- b2").map((i) => i.depth)).toEqual([0, 1, 2]);
  });

  it("leaves lists in block quotes and code alone", () => {
    expect(listItems("> - quoted\n\n```\n- code\n```")).toEqual([]);
  });
});

describe("moving an item", () => {
  it("takes everything nested under it", () => {
    // `at` counts lines of the text without the item: "- b" is line 1 there, the empty last line 2.
    expect(move("- a\n  - a1\n  - a2\n- b\n", 1, 2, 0)).toBe("- b\n- a\n  - a1\n  - a2\n");
  });

  it("moves to the top", () => {
    expect(move("- a\n- b\n- c", 3, 1, 0)).toBe("- c\n- a\n- b");
  });

  it("nests under the item above, and comes back out", () => {
    expect(move("- a\n- b\n- c", 3, 2, 1)).toBe("- a\n  - c\n- b");
    expect(move("- a\n  - c\n- b", 2, 3, 0)).toBe("- a\n- b\n- c");
  });

  it("indents under a number by the number's width", () => {
    expect(move("1. one\n2. two\n- x", 3, 2, 1)).toBe("1. one\n   - x\n2. two");
  });

  it("numbers a numbered list again", () => {
    expect(move("1. one\n2. two\n3. three", 3, 1, 0)).toBe("1. three\n2. one\n3. two");
    expect(move("1. one\n2. two\n3. three", 1, 3, 0)).toBe("1. two\n2. three\n3. one");
    expect(move("5. five\n6. six", 2, 1, 0)).toBe("5. six\n6. five");
  });

  it("keeps a list that numbers every item 1", () => {
    expect(move("1. a\n1. b\n1. c", 3, 1, 0)).toBe("1. c\n1. a\n1. b");
  });

  it("takes the mark of its new siblings, and the old list is numbered again", () => {
    const doc = "1. one\n2. two\n3. three\n\n- x\n- y";
    expect(move(doc, 5, 2, 0)).toBe("1. one\n2. x\n3. two\n4. three\n\n- y");
    expect(move(doc, 2, 5, 0)).toBe("1. one\n2. three\n\n- x\n- two\n- y");
  });

  it("keeps checkboxes, tabs and the text after the mark", () => {
    expect(move("- [ ] a\n\t- [x] a1\n- [ ] b", 1, 2, 0)).toBe("- [ ] b\n- [ ] a\n\t- [x] a1");
  });

  it("moves numbered items with their nested lines", () => {
    expect(move("1. a\n   - x\n2. b", 1, 2, 0)).toBe("1. b\n2. a\n   - x");
  });

  it("does nothing when it lands where it was", () => {
    expect(move("- a\n- b", 2, 2, 0)).toBeNull();
  });

  it("can't take another item's children", () => {
    // Before a1 the item can only sit at a1's depth: at the top it would make a1 its own child.
    expect(move("- a\n  - a1\n- b", 3, 2, 0)).toBe("- a\n  - b\n  - a1");
  });

  it("maps a caret on the moved line and on the lines around it", () => {
    const doc = "1. one\n2. two\n3. three";
    const r = moveItem(doc, itemAt(listItems(doc), 3), 1, 0)!;
    expect(r.map(3, 5)).toEqual({ line: 1, col: 5 });           // "3. th|ree" → "1. th|ree"
    expect(r.map(1, 4)).toEqual({ line: 2, col: 4 });
  });
});

describe("where a drag can drop", () => {
  it("offers every gap with the depths that keep the outline whole", () => {
    const doc = "- a\n  - a1\n- b\n- c";
    const items = listItems(doc);
    const gaps = dropGaps(doc, items, itemAt(items, 4));       // dragging c
    expect(gaps.map((g) => [g.at, g.line, g.min, g.max])).toEqual([
      [1, 1, 0, 0],      // before a
      [2, 2, 1, 1],      // before a1: only as a1's sibling
      [3, 3, 0, 2],      // after a1, before b: under a1, beside a1, or beside a
      [4, 4, 0, 1],      // where c is: beside b, or under b
    ]);
  });
});

describe("keys", () => {
  const doc = "- a\n  - b\n  - c\n- d";

  it("Alt+up and down swap an item with its neighbour", () => {
    expect(shift("- a\n- b\n- c", 2, "up")).toBe("- b\n- a\n- c");
    expect(shift("- a\n- b\n- c", 2, "down")).toBe("- a\n- c\n- b");
    expect(shift(doc, 1, "down")).toBe("- d\n- a\n  - b\n  - c");
  });

  it("Tab nests under the item above; the first item stays", () => {
    expect(shift(doc, 3, "in")).toBe("- a\n  - b\n    - c\n- d");
    expect(shift(doc, 2, "in")).toBe("stay");
  });

  it("Shift+Tab goes out to just after its parent, as in Workflowy", () => {
    expect(shift(doc, 2, "out")).toBe("- a\n  - c\n- b\n- d");
    expect(shift(doc, 1, "out")).toBe("stay");
  });

  it("isn't a list key outside a list", () => {
    expect(shift("Just text", 1, "up")).toBeNull();
  });
});
