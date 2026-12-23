// Headings fold, as in Obsidian and Google Docs: a small chevron before each heading that has something under it
// tucks its section away (up to the next heading of the same or a higher level) and brings it back. The section
// itself comes from @codemirror/lang-markdown's own fold service.
import { codeFolding, ensureSyntaxTree, foldable, foldEffect, foldedRanges, forceParsing, syntaxTree, unfoldEffect } from "@codemirror/language";
import type { EditorState, Line, Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { onTap } from "./live-preview";

/** The folded range that starts at the end of this line, if any. */
function foldedAt(state: EditorState, line: Line): { from: number; to: number } | null {
  let found: { from: number; to: number } | null = null;
  foldedRanges(state).between(line.to, line.to, (from, to) => { if (from === line.to) found = { from, to }; });
  return found;
}

/** Fold this heading's section, or unfold it. */
export function toggleSection(view: EditorView, pos: number) {
  const line = view.state.doc.lineAt(pos);
  const open = foldedAt(view.state, line);
  const range = open ?? foldable(view.state, line.from, line.to);
  if (range) view.dispatch({ effects: (open ? unfoldEffect : foldEffect).of(range) });
}

class Chevron extends WidgetType {
  constructor(readonly folded: boolean) { super(); }
  eq(o: Chevron) { return o.folded === this.folded; }
  toDOM(view: EditorView) {
    const el = document.createElement("span");
    el.className = `cm-fold${this.folded ? " cm-fold-shut" : ""}`;
    el.setAttribute("role", "button");
    el.setAttribute("aria-label", this.folded ? "Show this section" : "Fold this section");
    el.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>';
    onTap(el, () => toggleSection(view, view.posAtDOM(el)));
    return el;
  }
  ignoreEvent() { return true; }
}

function chevrons(view: EditorView): DecorationSet {
  const { state } = view;
  const out: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from, to,
      enter(n) {
        if (!/^ATXHeading\d$/.test(n.name)) return;
        const line = state.doc.lineAt(n.from);
        const shut = foldedAt(state, line) !== null;
        if (shut || foldable(state, line.from, line.to)) out.push(Decoration.widget({ widget: new Chevron(shut), side: -1 }).range(line.from));
        return false;
      },
    });
  }
  return Decoration.set(out, true);
}

/** Every heading's line, named by its words and which one of those words it is, so an edit above doesn't rename it. */
function headings(state: EditorState): { name: string; line: Line }[] {
  const out: { name: string; line: Line }[] = [];
  const seen = new Map<string, number>();
  (ensureSyntaxTree(state, state.doc.length, 200) ?? syntaxTree(state)).iterate({
    enter(n) {
      if (!/^ATXHeading\d$/.test(n.name)) return;
      const line = state.doc.lineAt(n.from);
      const nth = (seen.get(line.text) ?? 0) + 1;
      seen.set(line.text, nth);
      out.push({ name: `${line.text}|${nth}`, line });
      return false;
    },
  });
  return out;
}

/** Folded sections stay folded when he comes back to the note: kept on this device (a per-device convenience, so localStorage). */
const keepFolds = (noteId: string) => {
  const key = `saxi:folds:${noteId}`;
  return ViewPlugin.fromClass(class {
    constructor(view: EditorView) {
      let shut: string[] = [];
      try { shut = JSON.parse(localStorage.getItem(key) ?? "[]"); } catch { /* private window: nothing kept */ }
      // After the editor's own setup, and with the whole note parsed (at first only its top is): a section ends at the next
      // heading. A note too long for that opens unfolded.
      if (shut.length) queueMicrotask(() => {
        if (!forceParsing(view, view.state.doc.length, 500)) return;
        const ranges = headings(view.state).filter((h) => shut.includes(h.name)).map(({ line }) => foldable(view.state, line.from, line.to));
        view.dispatch({ effects: ranges.flatMap((r) => (r ? [foldEffect.of(r)] : [])) });
      });
    }
    update(u: ViewUpdate) {
      if (!u.transactions.some((t) => t.effects.some((e) => e.is(foldEffect) || e.is(unfoldEffect)))) return;
      const shut = headings(u.state).filter((h) => foldedAt(u.state, h.line)).map((h) => h.name);
      try {
        if (shut.length) localStorage.setItem(key, JSON.stringify(shut));
        else localStorage.removeItem(key);
      } catch { /* private window */ }
    }
  });
};

/** Folding, the chevrons, and what a folded section shows: a quiet "…" that opens it on a tap. */
export const headingFolds = (noteId: string) => [
  codeFolding({
    placeholderDOM(view) {
      const el = document.createElement("span");
      el.className = "cm-fold-more";
      el.textContent = "…";
      el.setAttribute("aria-label", "Show this section");
      onTap(el, () => toggleSection(view, view.posAtDOM(el)));
      return el;
    },
  }),
  ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = chevrons(view); }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state)
        || u.transactions.some((t) => t.effects.some((e) => e.is(foldEffect) || e.is(unfoldEffect)))) {
        this.decorations = chevrons(u.view);
      }
    }
  }, { decorations: (p) => p.decorations }),
  keepFolds(noteId),
];
