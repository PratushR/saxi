import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { backtick, formatState, lineKind, setLines, toggleInline } from "./format";
import { notesMarkdown } from "./markdown-lang";

/** A state with the parse finished (as live-preview.test.ts does), the selection from..to. */
function state(doc: string, from: number, to = from) {
  const s = EditorState.create({ doc, selection: EditorSelection.range(from, to), extensions: [notesMarkdown()] });
  ensureSyntaxTree(s, doc.length, 5000);
  return s.update({}).state;
}
const run = (s: EditorState, spec: TransactionSpec) => {
  const next = s.update(spec).state;
  return { doc: next.doc.toString(), sel: [next.selection.main.from, next.selection.main.to] };
};

describe("lines", () => {
  it("knows what a line is", () => {
    expect(["# a", "### a", "#### a", "> a", "- [x] a", "* a", "12. a", "#tag", "a"].map(lineKind))
      .toEqual(["h1", "h3", "h3", "quote", "task", "bullet", "ordered", "plain", "plain"]);
  });

  it("turns lines into a kind and back, keeping indent and the caret on the text", () => {
    expect(run(state("eggs", 0), setLines(state("eggs", 0), "task"))).toEqual({ doc: "- [ ] eggs", sel: [6, 6] });
    const s = state("- [ ] eggs", 8);
    expect(run(s, setLines(s, "plain"))).toEqual({ doc: "eggs", sel: [2, 2] });
    const t = state("  - eggs", 5);
    expect(run(t, setLines(t, "h2")).doc).toBe("  ## eggs");
  });

  it("numbers several lines, carrying on from a number above", () => {
    const doc = "1. one\neggs\n\nmilk";
    const s = state(doc, 7, doc.length);
    expect(run(s, setLines(s, "ordered")).doc).toBe("1. one\n2. eggs\n\n3. milk");
  });
});

describe("marks", () => {
  it("puts a mark on the selection, without the spaces at its edges", () => {
    const s = state("buy fresh milk", 3, 9);
    expect(run(s, toggleInline(s, "**"))).toEqual({ doc: "buy **fresh** milk", sel: [6, 11] });
  });

  it("takes a mark off when the cursor is inside it", () => {
    const s = state("buy **fresh** milk", 8);
    expect(formatState(s).bold).toBe(true);
    expect(run(s, toggleInline(s, "**"))).toEqual({ doc: "buy fresh milk", sel: [6, 6] });
  });

  it("marks the word at the cursor, or leaves an empty pair to type into", () => {
    const s = state("buy milk", 6);
    expect(run(s, toggleInline(s, "*")).doc).toBe("buy *milk*");
    const e = state("buy ", 4);
    expect(run(e, toggleInline(e, "~~"))).toEqual({ doc: "buy ~~~~", sel: [6, 6] });
  });

  it("over several lines, marks each line's text and leaves list marks outside", () => {
    const doc = "- eggs\n- milk";
    const s = state(doc, 0, doc.length);
    expect(run(s, toggleInline(s, "`")).doc).toBe("- `eggs`\n- `milk`");
  });

  it("says what's on at the cursor", () => {
    expect(formatState(state("## a *b* `c`", 6))).toEqual({ bold: false, italic: true, strike: false, code: false, line: "h2" });
    expect(formatState(state("a *b*", 5)).italic).toBe(false);                    // just after it: off
  });
});

describe("backticks over a selection", () => {
  /** Types ` three times over the selection, returning each result. */
  const thrice = (doc: string, from: number, to: number) => {
    let s = state(doc, from, to);
    const out: { doc: string; sel: number[] }[] = [];
    for (let i = 0; i < 3; i++) {
      const r = run(s, backtick(s)!);
      out.push(r);
      s = state(r.doc, r.sel[0], r.sel[1]);
    }
    return out;
  };

  it("wraps once, twice, then makes a code block on its own lines", () => {
    const [one, two, three] = thrice("x\none\ntwo\ny", 2, 9);
    expect(one).toEqual({ doc: "x\n`one\ntwo`\ny", sel: [3, 10] });
    expect(two.doc).toBe("x\n``one\ntwo``\ny");
    expect(three.doc).toBe("x\n```\none\ntwo\n```\ny");
    expect(three.doc.slice(three.sel[0], three.sel[1])).toBe("one\ntwo");
  });

  it("splits the line around a selection in the middle of it, and drops a selected line's newline", () => {
    expect(thrice("a b c", 2, 3)[2].doc).toBe("a\n```\nb\n```\nc");
    expect(thrice("one\ntwo\n", 0, 4)[2].doc).toBe("```\none\n```\ntwo\n");
  });

  it("does nothing special without a selection", () => {
    expect(backtick(state("abc", 1))).toBeNull();
  });
});
