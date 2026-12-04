// Tables, as Obsidian shows them: a grid while the cursor is elsewhere, the raw Markdown while it's inside (a tap on
// the grid puts it there). And Markdown pasted from an LLM whose table cells hold line breaks (Gemini's copy does
// this) is joined back into one line per row, so it stays a table instead of turning into loose pipes.
import { syntaxTree } from "@codemirror/language";
import { StateField, type EditorState, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { marked, type Token, type Tokens } from "marked";
import { markdownFromPaste } from "./paste-html";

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

/** Marked's inline tokens as DOM: bold, italic, code, strikethrough and links; anything else as its text. */
function inline(tokens: Token[] | undefined, fallback: string): Node[] {
  if (!tokens?.length) return [document.createTextNode(fallback)];
  return tokens.map((t) => {
    const wrap = (tag: string, cls?: string) => {
      const el = document.createElement(tag);
      if (cls) el.className = cls;
      el.append(...inline((t as Tokens.Generic).tokens, (t as Tokens.Generic).text ?? ""));
      return el;
    };
    switch (t.type) {
      case "strong": return wrap("strong", "cm-strong");
      case "em": return wrap("em", "cm-em");
      case "del": return wrap("s", "cm-strike");
      case "codespan": return Object.assign(document.createElement("code"), { className: "cm-icode", textContent: (t as Tokens.Codespan).text });
      case "link": return wrap("span", "cm-link-raw");
      case "br": return document.createElement("br");
      case "text": return (t as Tokens.Text).tokens ? wrap("span") : document.createTextNode((t as Tokens.Text).text);
      default: return document.createTextNode("raw" in t ? String(t.raw) : "");
    }
  });
}

class TableWidget extends WidgetType {
  constructor(readonly source: string) { super(); }
  eq(o: TableWidget) { return o.source === this.source; }
  // Until a grid is first drawn CodeMirror takes it for one line tall; drawn later above the screen, a table pushed the
  // text down (236 px for 7 rows) while he scrolled up (his note of 5 Nov). Rows (less the --- line) × a drawn row.
  get estimatedHeight() { return 15 + 35 * Math.max(1, this.source.split("\n").length - 1); }
  toDOM() {
    const box = document.createElement("div");
    box.className = "cm-grid";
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
        cell.append(...inline(c.tokens, c.text));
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
  ignoreEvent() { return false; }          // a tap goes to the editor, which puts the cursor in the table: raw
}

function grids(state: EditorState): DecorationSet {
  const out: Range<Decoration>[] = [];
  const sel = state.selection.main;
  syntaxTree(state).iterate({
    enter(n) {
      if (n.name !== "Table") return;
      const from = state.doc.lineAt(n.from).from;
      const to = state.doc.lineAt(n.to).to;
      if (sel.from > to || sel.to < from) {
        out.push(Decoration.replace({ widget: new TableWidget(state.doc.sliceString(from, to)), block: true }).range(from, to));
      }
      return false;
    },
  });
  return Decoration.set(out);
}

/** The grids, and the paste: formatting copied as HTML becomes Markdown (paste-html.ts), a pasted table stays a table. */
export const tables = () => [
  StateField.define<DecorationSet>({
    create: grids,
    update: (deco, tr) => (tr.docChanged || tr.selection || syntaxTree(tr.state) !== syntaxTree(tr.startState) ? grids(tr.state) : deco),
    provide: (f) => EditorView.decorations.from(f),
  }),
  EditorView.domEventHandlers({
    paste(e, view) {
      const text = e.clipboardData?.getData("text/plain");
      if (!text || view.state.readOnly) return false;
      const fromHtml = markdownFromPaste(e.clipboardData?.getData("text/html") ?? "", text);
      const head = view.state.selection.main.from;
      const midLine = head > view.state.doc.lineAt(head).from;
      const tidy = fromHtml !== null ? (midLine ? "\n\n" : "") + fromHtml : tidyTables(text);   // its headings start a line
      if (tidy === text) return false;
      e.preventDefault();
      view.dispatch({ ...view.state.replaceSelection(tidy), userEvent: "input.paste", scrollIntoView: true });
      return true;
    },
  }),
];
