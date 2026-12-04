import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { notesMarkdown } from "./markdown-lang";
import { previewDecorations, slug, type PreviewOptions } from "./live-preview";

const opts: PreviewOptions = { readOnly: false, canLink: (t) => t === "Landlord call", open: () => {} };
const DOC = "# Office\n\nRent is **40k** and *maybe* less.\n- [ ] ask for terms\n- [x] visit\n- plain\nSee [[Landlord call]] and [[Nope]], [site](https://example.com).\n> quoted\n\n---\n";

/** What the reader sees: the text with hidden ranges dropped and widgets as ⟨kind:label⟩, plus line and mark classes. */
function render(doc: string, focused: boolean, cursor = 0) {
  // A new state's first parse gets ~20 ms, which a busy machine (the full suite in parallel) runs out of. Finish the
  // parse, then an empty transaction hands the finished tree to the state, as the live editor gets it on its next update.
  const first = EditorState.create({ doc, selection: EditorSelection.cursor(cursor), extensions: [notesMarkdown()] });
  ensureSyntaxTree(first, doc.length, 5000);
  const state = first.update({}).state;
  const deco = previewDecorations(state, focused, opts);
  const replaced: [number, number, string][] = [];
  const classes = new Set<string>();
  deco.between(0, doc.length, (from, to, d) => {
    const spec = d.spec as { widget?: { constructor: { name: string }; label?: string; checked?: boolean; text?: string }; class?: string };
    if (spec.class) classes.add(spec.class);
    else if (from < to) {
      const w = spec.widget;
      replaced.push([from, to, !w ? "" : w.label !== undefined ? `⟨link:${w.label}⟩` : w.checked !== undefined ? `⟨${w.checked ? "x" : " "}⟩`
        : w.text !== undefined ? `⟨${w.text}⟩` : `⟨${w.constructor.name}⟩`]);
    }
  });
  let text = "", at = 0;
  for (const [from, to, shown] of replaced.sort((a, b) => a[0] - b[0])) { text += doc.slice(at, from) + shown; at = to; }
  return { text: text + doc.slice(at), classes };
}

describe("live preview", () => {
  it("reads like a page when the note isn't being edited", () => {
    const { text, classes } = render(DOC, false);
    expect(text).toBe("Office\n\nRent is 40k and maybe less.\n⟨ ⟩ask for terms\n⟨x⟩visit\n⟨•⟩ plain\n"
      + "See ⟨link:Landlord call⟩ and ⟨link:Nope⟩, ⟨link:site⟩.\nquoted\n\n⟨RuleWidget⟩\n");
    for (const c of ["cm-h cm-h1", "cm-strong", "cm-em", "cm-done", "cm-quote"]) expect(classes).toContain(c);
  });

  it("shows the raw Markdown on the line being edited, and only there", () => {
    const line3 = DOC.indexOf("Rent") + 2;
    const { text } = render(DOC, true, line3);
    expect(text).toContain("Rent is **40k** and *maybe* less.");
    expect(text.startsWith("Office\n")).toBe(true);                 // other lines stay formatted
    expect(text).toContain("⟨link:Landlord call⟩");
  });

  it("keeps a checkbox while editing its line, unless the cursor is inside the marker", () => {
    const item = DOC.indexOf("- [ ] ask");
    expect(render(DOC, true, item + 8).text).toContain("⟨ ⟩ask for terms");
    expect(render(DOC, true, item + 3).text).toContain("- [ ] ask for terms");
  });

  it("keeps a bullet or a number drawn while its line is edited, unless the cursor is in it", () => {
    const doc = "- plain\n1. first\n2. [ ] second\n";
    expect(render(doc, true, 5).text).toBe("⟨•⟩ plain\n⟨1.⟩ first\n⟨2.⟩ ⟨ ⟩second\n");
    expect(render(doc, true, 1).text).toBe("- plain\n⟨1.⟩ first\n⟨2.⟩ ⟨ ⟩second\n");
    expect(render(doc, true, doc.indexOf("1.") + 2).text).toBe("⟨•⟩ plain\n1. first\n⟨2.⟩ ⟨ ⟩second\n");
  });

  it("leaves code blocks and tables as they are", () => {
    const doc = "```js\nconst a = **b**;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n";
    const { text, classes } = render(doc, false);
    expect(text).toBe(doc);
    for (const c of ["cm-codeblock", "cm-fence", "cm-table"]) expect(classes).toContain(c);
  });
});

describe("slug (a contents list's #links)", () => {
  it("names headings as GitHub and LLM-written contents lists do", () => {
    expect(slug("0. The one-page version")).toBe("0-the-one-page-version");
    expect(slug("3. Who she is (the buyer)")).toBe("3-who-she-is-the-buyer");
    expect(slug("7. What we say, and what we never say")).toBe("7-what-we-say-and-what-we-never-say");
    expect(slug("10. From stranger to client: the sales path")).toBe("10-from-stranger-to-client-the-sales-path");
  });
});
