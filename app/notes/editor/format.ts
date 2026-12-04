// The toolbar's formatting, as Markdown: what a line is (a heading, a quote, a kind of list) and the marks on text
// (bold, italic, strikethrough, code). Each button toggles, and formatState tells the toolbar what's on where the
// cursor is, so a button shows it's on and a second tap takes it off. Read from the editor's own parse, so it agrees
// with what the live preview draws.
import { syntaxTree } from "@codemirror/language";
import { EditorSelection, type ChangeSpec, type EditorState, type TransactionSpec } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

export type LineKind = "plain" | "task" | "bullet" | "ordered" | "quote" | "h1" | "h2" | "h3";
export type InlineMark = "**" | "*" | "~~" | "`";
export type Format = { bold: boolean; italic: boolean; strike: boolean; code: boolean; line: LineKind };

// Indent, then what makes the line a heading, quote or list item (a checkbox counts as part of it).
const PREFIX = /^(\s*)(#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s*|[-*+]\s+|\d{1,9}[.)]\s+)?/;

export function lineKind(text: string): LineKind {
  const p = PREFIX.exec(text)![2] ?? "";
  if (p.startsWith("#")) return (["h1", "h2", "h3"] as const)[Math.min(3, p.trim().length) - 1];
  if (p.startsWith(">")) return "quote";
  if (/\[[ xX]\]/.test(p)) return "task";
  if (/^[-*+]/.test(p)) return "bullet";
  return /^\d/.test(p) ? "ordered" : "plain";
}

const prefixFor = (kind: LineKind, n: number) =>
  ({ plain: "", task: "- [ ] ", bullet: "- ", ordered: `${n}. `, quote: "> ", h1: "# ", h2: "## ", h3: "### " })[kind];

/**
 * Makes every line the selection touches `kind` (its indent kept; "plain" takes the heading, quote or list mark off).
 * Numbers carry on from a numbered line just above. Blank lines inside a longer selection stay blank.
 */
export function setLines(state: EditorState, kind: LineKind): TransactionSpec {
  const { from, to } = state.selection.main;
  const first = state.doc.lineAt(from).number, last = state.doc.lineAt(to).number;
  const above = first > 1 ? /^(\s*)(\d{1,9})[.)]\s/.exec(state.doc.line(first - 1).text) : null;
  const ownIndent = PREFIX.exec(state.doc.line(first).text)![1];
  let n = above && above[1] === ownIndent ? Number(above[2]) + 1 : 1;
  const changes: ChangeSpec[] = [];
  for (let l = first; l <= last; l++) {
    const line = state.doc.line(l);
    if (!line.text.trim() && first !== last) continue;
    const m = PREFIX.exec(line.text)!;
    changes.push({ from: line.from + m[1].length, to: line.from + m[0].length, insert: prefixFor(kind, n++) });
  }
  const set = state.changes(changes);
  return { changes: set, selection: state.selection.map(set, 1), userEvent: "input.format", scrollIntoView: true };
}

const NODE: Record<InlineMark, string> = { "**": "StrongEmphasis", "*": "Emphasis", "~~": "Strikethrough", "`": "InlineCode" };
const MARK_NODE: Record<string, string> = { StrongEmphasis: "EmphasisMark", Emphasis: "EmphasisMark", Strikethrough: "StrikethroughMark", InlineCode: "CodeMark" };

/** The `name` node holding [from, to]; with no selection, the cursor must be inside it (not just after its last mark). */
function around(state: EditorState, name: string, from: number, to: number): SyntaxNode | null {
  for (const side of [-1, 1] as const) {
    for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(from, side); n; n = n.parent) {
      if (n.name === name && (from === to ? n.from < from && from < n.to : n.from <= from && to <= n.to)) return n;
    }
  }
  return null;
}

/**
 * Bold, italic, strikethrough or code on the selection: off when it's already inside that mark, else on. With no
 * selection, the word at the cursor; between words, an empty pair with the cursor inside, to type into. Over several
 * lines, each line's text gets its own pair (a pair can't cross lines in Markdown), list marks left outside.
 */
export function toggleInline(state: EditorState, mark: InlineMark): TransactionSpec {
  const sel = state.selection.main;
  const inside = around(state, NODE[mark], sel.from, sel.to);
  if (inside) {
    const marks = inside.getChildren(MARK_NODE[inside.name]);
    const set = state.changes([marks[0], marks.at(-1)!].filter((m, i, all) => m && all.indexOf(m) === i).map((m) => ({ from: m.from, to: m.to })));
    return { changes: set, selection: state.selection.map(set), userEvent: "input.format" };
  }
  let { from, to } = sel;
  if (from === to) {
    const word = state.wordAt(from);
    if (!word) return { changes: { from, insert: mark + mark }, selection: EditorSelection.cursor(from + mark.length), userEvent: "input.format" };
    ({ from, to } = word);
  }
  const changes: ChangeSpec[] = [];
  const first = state.doc.lineAt(from).number, last = state.doc.lineAt(to).number;
  let start = from, end = to;
  for (let l = first; l <= last; l++) {
    const line = state.doc.line(l);
    let a = Math.max(from, line.from + PREFIX.exec(line.text)![0].length), b = Math.min(to, line.to);
    while (a < b && /\s/.test(state.doc.sliceString(a, a + 1))) a++;
    while (b > a && /\s/.test(state.doc.sliceString(b - 1, b))) b--;
    if (a >= b) continue;
    if (l === first) start = a;
    if (l === last) end = b;
    changes.push({ from: a, insert: mark }, { from: b, insert: mark });
  }
  if (!changes.length) return {};
  const set = state.changes(changes);
  return { changes: set, selection: EditorSelection.range(set.mapPos(start, 1), set.mapPos(end, -1)), userEvent: "input.format" };
}

/** What's on where the cursor is: the marks around it and what its line is. */
export function formatState(state: EditorState): Format {
  const { from, to, head } = state.selection.main;
  const on = (mark: InlineMark) => around(state, NODE[mark], from, to) !== null;
  return { bold: on("**"), italic: on("*"), strike: on("~~"), code: on("`"), line: lineKind(state.doc.lineAt(head).text) };
}

/**
 * A ` typed over a selection wraps it, as in Obsidian (his note of 5 Nov): once `code`, twice ``code``, and the third
 * time a code block on its own lines, ``` above and below, which shows a Copy button. Null: no selection, type as usual.
 */
export function backtick(state: EditorState): TransactionSpec | null {
  const { from, to } = state.selection.main;
  if (from === to || state.selection.ranges.length > 1) return null;
  const doc = state.doc;
  if (from >= 2 && doc.sliceString(from - 2, from) === "``" && doc.sliceString(to, to + 2) === "``") {
    const code = doc.sliceString(from, to).replace(/\n$/, "");
    const start = doc.lineAt(from - 2), end = doc.lineAt(to + 2);
    const before = doc.sliceString(start.from, from - 2).trimEnd(), after = doc.sliceString(to + 2, end.to).trimStart();
    const head = before ? `${before}\n` : "";
    const at = start.from + head.length + 4;
    return {
      changes: { from: start.from, to: end.to, insert: `${head}\`\`\`\n${code}\n\`\`\`${after ? `\n${after}` : ""}` },
      selection: EditorSelection.range(at, at + code.length), userEvent: "input.type",
    };
  }
  return { changes: [{ from, insert: "`" }, { from: to, insert: "`" }], selection: EditorSelection.range(from + 1, to + 1), userEvent: "input.type" };
}
