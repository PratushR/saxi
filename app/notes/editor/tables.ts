// Tables, as Obsidian shows them: a grid while the cursor is elsewhere, the raw Markdown while it's inside (a tap on
// the grid puts it there). And Markdown pasted from an LLM whose table cells hold line breaks (Gemini's copy does
// this) is joined back into one line per row, so it stays a table instead of turning into loose pipes.
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { StateField, type EditorState, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { marked, type Token, type Tokens } from "marked";
import { onTap, type LinkTarget } from "./live-preview";
import { markdownFromPaste } from "./paste-html";
import { markdownFromPlain } from "./paste-plain";

const DELIMITER = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/m;
const ROW = /^\s*\|/;

const CLOSED = /\|\s*$/;

/**
 * A table written with a "|" at both ends of its rows: a row that doesn't end with one yet is still open (a line
 * break inside a cell), and the lines after it join it until one closes it. Text right after a closed row ends the
 * table. The table gets the blank lines Markdown needs before and after it.
 */
export function tidyTables(text: string): string {
  if (!DELIMITER.test(text)) return text;
  const out: string[] = [];
  let inTable = false;
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (inTable) {
      const last = out[out.length - 1];
      if (!line.trim()) inTable = false;
      else if (!CLOSED.test(last)) {
        out[out.length - 1] = `${last.trimEnd()} ${line.trim()}`;
        continue;
      } else if (!ROW.test(line)) {
        inTable = false;
        out.push("");
      }
    } else if (DELIMITER.test(line) && out.length && out[out.length - 1].includes("|")) {
      const header = out.pop()!;
      if (out.length && out[out.length - 1].trim()) out.push("");
      out.push(header);
      inTable = ROW.test(header) && CLOSED.test(header);
    }
    out.push(line);
  }
  return out.join("\n");
}

type Open = (target: LinkTarget) => void;

/** Marked's inline tokens as DOM: bold, italic, code, strikethrough and links; anything else as its text. */
function inline(tokens: Token[] | undefined, fallback: string, open: Open): Node[] {
  if (!tokens?.length) return [document.createTextNode(fallback)];
  return tokens.map((t) => {
    const wrap = (tag: string, cls?: string) => {
      const el = document.createElement(tag);
      if (cls) el.className = cls;
      el.append(...inline((t as Tokens.Generic).tokens, (t as Tokens.Generic).text ?? "", open));
      return el;
    };
    switch (t.type) {
      case "strong": return wrap("strong", "cm-strong");
      case "em": return wrap("em", "cm-em");
      case "del": return wrap("s", "cm-strike");
      case "codespan": return Object.assign(document.createElement("code"), { className: "cm-icode", textContent: (t as Tokens.Codespan).text });
      case "link": {
        const { href } = t as Tokens.Link;
        if (!/^(https?:|mailto:|note:)/i.test(href)) return wrap("span", "cm-link-raw");
        const el = wrap("span", "cm-link");
        onTap(el, () => open({ href }));
        return el;
      }
      case "br": return document.createElement("br");
      case "text": return (t as Tokens.Text).tokens ? wrap("span") : document.createTextNode((t as Tokens.Text).text);
      default: return document.createTextNode("raw" in t ? String(t.raw) : "");
    }
  });
}

/** Where a cell's words end in its row's Markdown: cell 1 of "| a | b |" → after the b. A "\|" is part of its cell. */
export function cellEnd(row: string, cell: number): number {
  const pipes = [...row.matchAll(/\\.|\|/g)].filter((m) => m[0] === "|").map((m) => m.index);
  if (!ROW.test(row)) pipes.unshift(-1);
  const from = (pipes[cell] ?? -1) + 1, to = pipes[cell + 1] ?? row.length;
  const words = row.slice(from, to).trimEnd();
  return words ? from + words.length : Math.min(from + 1, to);
}

class TableWidget extends WidgetType {
  constructor(readonly source: string, readonly open: Open) { super(); }
  eq(o: TableWidget) { return o.source === this.source; }
  // Until a grid is first drawn CodeMirror takes it for one line tall; drawn later above the screen, a table pushed the
  // text down (236 px for 7 rows) while he scrolled up (his note of 5 Nov). Rows (less the --- line) × a drawn row.
  get estimatedHeight() { return 15 + 35 * Math.max(1, this.source.split("\n").length - 1); }
  toDOM(view: EditorView) {
    const box = document.createElement("div");
    box.className = "cm-grid";
    // A click on a cell puts the cursor at the end of that cell. Left to the editor it went to the start or the end of the
    // whole table, whichever half was clicked (his note, 6 Nov).
    box.addEventListener("mousedown", (e) => {
      const at = e.target as HTMLElement, cell = at.closest<HTMLTableCellElement>("th, td");
      if (!cell || at.closest(".cm-link") || e.button !== 0 || e.shiftKey || view.state.readOnly) return;
      e.preventDefault();
      e.stopPropagation();
      const row = (cell.parentElement as HTMLTableRowElement).rowIndex;       // the header is 0, with the |---| line under it
      const line = view.state.doc.line(view.state.doc.lineAt(view.posAtDOM(box)).number + (row && row + 1));
      view.dispatch({ selection: { anchor: line.from + cellEnd(line.text, cell.cellIndex) }, scrollIntoView: true, userEvent: "select.pointer" });
      view.focus();
    });
    const table = marked.lexer(this.source).find((t): t is Tokens.Table => t.type === "table");
    if (!table) {
      box.textContent = this.source;
      return box;
    }
    const el = document.createElement("table");
    const row = (cells: Tokens.TableCell[], tag: "th" | "td") => {
      const tr = document.createElement("tr");
      cells.forEach((c, i) => {
        const cell = document.createElement(tag);
        const align = table.align[i];
        if (align) cell.style.textAlign = align;
        cell.append(...inline(c.tokens, c.text, this.open));
        tr.append(cell);
      });
      return tr;
    };
    const head = document.createElement("thead");
    head.append(row(table.header, "th"));
    const body = document.createElement("tbody");
    for (const r of table.rows) body.append(row(r, "td"));
    el.append(head, body);
    box.append(el);
    return box;
  }
  ignoreEvent(e: Event) { return Boolean((e.target as Element).closest?.(".cm-link")); }          // a link's tap only opens it
}

function grids(state: EditorState, open: Open): DecorationSet {
  const out: Range<Decoration>[] = [];
  const sel = state.selection.main;
  syntaxTree(state).iterate({
    enter(n) {
      if (n.name !== "Table") return;
      const from = state.doc.lineAt(n.from).from;
      const to = state.doc.lineAt(n.to).to;
      if (sel.from > to || sel.to < from) {
        out.push(Decoration.replace({ widget: new TableWidget(state.doc.sliceString(from, to), open), block: true }).range(from, to));
      }
      return false;
    },
  });
  return Decoration.set(out);
}

/**
 * Plain text that is just landing at `from`: a tick later an LLM's answer gets its shape back (paste-plain.ts) and a
 * table its rows, as a step of its own, so one Undo gives the text back as it came. A paste comes here, and so does the
 * phone keyboard's clipboard, which puts text in without a paste event (markdown-editor.tsx).
 */
export function reshapeSoon(view: EditorView, from: number, text: string) {
  const raw = view.state.toText(text).toString(), tidy = tidyTables(raw);
  const answer = markdownFromPlain(tidy);
  if ((answer ?? tidy) === raw) return;
  setTimeout(() => {
    const { doc, selection } = view.state, to = from + raw.length;
    if (view.composing || doc.sliceString(from, to) !== raw) return;          // still being typed, or not where it was
    const insert = (answer !== null && from > doc.lineAt(from).from ? "\n\n" : "") + (answer ?? tidy);      // a title starts a line
    view.dispatch({
      changes: { from, to, insert }, selection: selection.main.head === to ? { anchor: from + insert.length } : undefined,
      annotations: isolateHistory.of("full"), userEvent: "input.paste", scrollIntoView: true,
    });
  });
}

/** The grids, whose links go to `open`, and the paste: formatting copied as HTML becomes Markdown (paste-html.ts). */
export const tables = (open: Open) => [
  StateField.define<DecorationSet>({
    create: (state) => grids(state, open),
    update: (deco, tr) => (tr.docChanged || tr.selection || syntaxTree(tr.state) !== syntaxTree(tr.startState) ? grids(tr.state, open) : deco),
    provide: (f) => EditorView.decorations.from(f),
  }),
  EditorView.domEventHandlers({
    paste(e, view) {
      const text = e.clipboardData?.getData("text/plain");
      if (!text || view.state.readOnly) return false;
      const fromHtml = markdownFromPaste(e.clipboardData?.getData("text/html") ?? "", text);
      const head = view.state.selection.main.from;
      if (fromHtml === null) {
        reshapeSoon(view, head, text);
        return false;
      }
      const midLine = head > view.state.doc.lineAt(head).from;
      e.preventDefault();
      view.dispatch({ ...view.state.replaceSelection((midLine ? "\n\n" : "") + fromHtml), userEvent: "input.paste", scrollIntoView: true });   // its headings start a line
      return true;
    },
  }),
];
