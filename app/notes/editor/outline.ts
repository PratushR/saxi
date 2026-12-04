// Lists as an outline, the way Workflowy and Obsidian's Outliner plugin treat them: an item is its line plus everything
// nested under it, and it moves as one block, by drag (list-drag.ts) or by keys (Alt+↑/↓, Ctrl+Shift+↑/↓, Tab,
// Shift+Tab). Pure, text in and text out, with the editor's own Markdown parser, so an item here is an item on screen.
import { markdownLanguage } from "@codemirror/lang-markdown";

export type Item = {
  first: number;      // its first line, 1-based like CodeMirror's doc.line()
  last: number;       // its last line: nested items and continuation lines included, trailing blank lines not
  depth: number;      // 0 at the top
  parent: number;     // index of the item it's nested in, -1 at the top
  list: number;       // where its list starts (an offset): siblings share it
  ordered: boolean;
  indent: string;     // the whitespace before its mark
  mark: string;       // "-", "*", "+", "3.", "2)"
  space: string;      // the whitespace between the mark and the text
};

const MARK = /^([ \t]*)(\d{1,9}[.)]|[-*+])([ \t]*)/;

/** Columns a run of whitespace takes, starting at column `from` (tabs stop every 4). */
function cols(ws: string, from = 0) {
  let c = from;
  for (const ch of ws) c = ch === "\t" ? c + 4 - (c % 4) : c + 1;
  return c - from;
}

/** Every list item, in document order. Lists inside block quotes are left out (their lines start with ">"). */
export function listItems(doc: string): Item[] {
  const starts = [0];
  for (let i = doc.indexOf("\n"); i !== -1; i = doc.indexOf("\n", i + 1)) starts.push(i + 1);
  const lineOf = (pos: number) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= pos) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  };
  const items: Item[] = [];
  const open: number[] = [];
  markdownLanguage.parser.parse(doc).iterate({
    enter: (n) => {
      if (n.name === "Blockquote") return false;
      if (n.name !== "ListItem") return;
      const first = lineOf(n.from);
      const text = doc.slice(starts[first - 1], first < starts.length ? starts[first] - 1 : doc.length);
      const m = MARK.exec(text);
      if (!m || m[1].length !== n.from - starts[first - 1]) { open.push(-1); return; }
      open.push(items.length);
      items.push({
        first, last: lineOf(Math.max(n.from, n.to - 1)), depth: open.filter((i) => i >= 0).length - 1,
        parent: open.slice(0, -1).filter((i) => i >= 0).at(-1) ?? -1, list: n.node.parent?.from ?? 0,
        ordered: n.node.parent?.name === "OrderedList", indent: m[1], mark: m[2], space: m[3],
      });
    },
    leave: (n) => { if (n.name === "ListItem") open.pop(); },
  });
  return items;
}

/** The smallest single change that turns `a` into `b`, so Undo, the caret and other edits' positions stay put. */
export function diff(a: string, b: string) {
  let from = 0;
  const max = Math.min(a.length, b.length);
  while (from < max && a.charCodeAt(from) === b.charCodeAt(from)) from++;
  let end = 0;
  while (end < max - from && a.charCodeAt(a.length - 1 - end) === b.charCodeAt(b.length - 1 - end)) end++;
  return { from, to: a.length - end, insert: b.slice(from, b.length - end) };
}

/** The deepest item whose lines include `line`, or -1. */
export function itemAt(items: Item[], line: number) {
  let best = -1;
  items.forEach((it, i) => { if (it.first <= line && line <= it.last && (best < 0 || it.depth > items[best].depth)) best = i; });
  return best;
}

const inside = (items: Item[], d: number, i: number) => i === d || (items[i].first > items[d].first && items[i].last <= items[d].last);

/**
 * Where a dragged item can land. `at` is a line of the text without the item (insert before it); `line` is the line of
 * the text as it is that the drop line is drawn above (lines + 1: below the last); `min`..`max` are the depths it can
 * take there without taking another item's children; `above` and `below` are the neighbouring items (-1: none).
 */
export type Gap = { at: number; line: number; min: number; max: number; above: number; below: number };

export function dropGaps(doc: string, items: Item[], d: number): Gap[] {
  const it = items[d];
  const len = it.last - it.first + 1;
  const others = items.map((_, i) => i).filter((i) => !inside(items, d, i));
  const lines = new Set<number>([it.first]);
  for (const i of others) {
    lines.add(items[i].first);
    if (items[i].depth === 0 && !others.some((j) => items[j].depth === 0 && items[j].list === items[i].list && items[j].first > items[i].first)) {
      lines.add(items[i].last + 1);                              // the end of a top-level list
    }
  }
  const total = doc.split("\n").length;
  const gaps = new Map<number, Gap>();
  for (const c of [...lines].sort((a, b) => a - b)) {
    if (c > it.first && c <= it.last) continue;                 // inside itself
    const own = c === it.first || c === it.last + 1;
    const at = c <= it.first ? c : c - len;
    if (gaps.has(at)) continue;
    const prev = own ? it.first - 1 : c - 1;
    const next = own ? it.last + 1 : c;
    let above = -1, below = -1;
    for (const i of others) {
      const x = items[i];
      if (x.first <= prev && prev <= x.last && (above < 0 || x.depth > items[above].depth)) above = i;
      if (x.first === next && (below < 0 || x.depth < items[below].depth)) below = i;
    }
    const min = below >= 0 ? items[below].depth : 0;
    const max = above >= 0 ? Math.max(min, items[above].depth + 1) : min;
    gaps.set(at, { at, line: own ? it.first : Math.min(c, total + 1), min, max, above, below });
  }
  return [...gaps.values()];
}

/** The item at `depth` among `i` and its ancestors, or -1. */
function ancestorAt(items: Item[], i: number, depth: number) {
  for (let k = i; k >= 0; k = items[k].parent) if (items[k].depth === depth) return k;
  return -1;
}

const number = (mark: string) => Number.parseInt(mark, 10);

export type Moved = {
  text: string;
  line: number;                                                  // the moved item's first line, now
  map: (line: number, col: number) => { line: number; col: number };   // a caret from before, where it lands now
};

/**
 * Moves item `d` with everything nested under it to before line `at` of the text without it, at `depth`. It takes
 * the indent and the kind of mark of its new siblings (a bullet dropped into a numbered list gets a number), and
 * numbered lists it leaves or joins are numbered again. Null when nothing would change.
 * ponytail: blank lines between items (loose lists) stay where they were; a list past "9." with nested items can
 * push them out by a column when it's numbered again (CodeMirror's own renumbering does the same).
 */
export function moveItem(doc: string, d: number, at: number, depth: number): Moved | null {
  const items = listItems(doc);
  const it = items[d];
  if (!it) return null;
  const lines = doc.split("\n");
  const len = it.last - it.first + 1;
  const rest = [...lines.slice(0, it.first - 1), ...lines.slice(it.last)];
  at = Math.max(1, Math.min(at, rest.length + 1));

  // The neighbours at the gap, as lines of the text without the item.
  const others = items.map((_, i) => i).filter((i) => !inside(items, d, i));
  const first = (i: number) => (items[i].first < it.first ? items[i].first : items[i].first - len);
  const last = (i: number) => (items[i].last >= it.first ? items[i].last - len : items[i].last);
  let above = -1, below = -1;
  for (const i of others) {
    if (first(i) <= at - 1 && at - 1 <= last(i) && (above < 0 || items[i].depth > items[above].depth)) above = i;
    if (first(i) === at && (below < 0 || items[i].depth < items[below].depth)) below = i;
  }
  const min = below >= 0 ? items[below].depth : 0;
  depth = Math.max(min, Math.min(depth, above >= 0 ? items[above].depth + 1 : min));

  const parent = depth === 0 || above < 0 ? -1 : ancestorAt(items, above, depth - 1);
  const prevSib = above < 0 ? -1 : ancestorAt(items, above, depth);
  const ref = prevSib >= 0 ? items[prevSib] : below >= 0 && items[below].depth === depth ? items[below] : null;
  const p = parent >= 0 ? items[parent] : null;
  const indent = ref ? ref.indent : p ? p.indent + " ".repeat(p.mark.length + Math.max(1, Math.min(4, cols(p.space, cols(p.indent) + p.mark.length)))) : "";
  const mark = ref ? (ref.ordered ? `${number(ref.mark)}${ref.mark.slice(-1)}` : ref.mark) : it.mark;
  const space = (ref ? ref.space : it.space) || " ";

  const block = lines.slice(it.first - 1, it.last);
  const oldContent = cols(it.indent) + it.mark.length + cols(it.space, cols(it.indent) + it.mark.length);
  const newContent = cols(indent) + mark.length + cols(space, cols(indent) + mark.length);
  const moved = block.map((line, k) => {
    if (k === 0) return indent + mark + space + line.slice(it.indent.length + it.mark.length + it.space.length);
    const ws = /^[ \t]*/.exec(line)![0];
    const c = cols(ws);
    if (!line.trim() || c < oldContent) return line;            // blank, or a lazy continuation of the text
    if (newContent === oldContent && ws.startsWith(it.indent)) return indent + line.slice(it.indent.length);
    return indent + " ".repeat(newContent - cols(indent) + c - oldContent) + line.slice(ws.length);
  });
  const out = [...rest.slice(0, at - 1), ...moved, ...rest.slice(at - 1)];
  if (out.join("\n") === doc) return null;

  // Where each line came from (1-based lines of the text as it was), for the caret.
  const restOrigin = [...Array.from({ length: it.first - 1 }, (_, i) => i + 1), ...Array.from({ length: lines.length - it.last }, (_, i) => it.last + 1 + i)];
  const origin = [...restOrigin.slice(0, at - 1), ...block.map((_, k) => it.first + k), ...restOrigin.slice(at - 1)];

  // Number again the numbered lists it joined and left.
  const after = listItems(out.join("\n"));
  const root = after.findIndex((x) => x.first === at && x.depth === depth);
  const sib = items.findIndex((x, i) => !inside(items, d, i) && x.parent === it.parent && x.list === it.list);
  const left = sib < 0 ? -1 : after.findIndex((x) => x.first === origin.indexOf(items[sib].first) + 1 && x.depth === items[sib].depth);
  const renumber = (k: number) => {
    const x = after[k];
    if (!x?.ordered) return;
    const sibs = after.filter((y) => y.list === x.list && y.parent === x.parent);
    const rootIn = root >= 0 && sibs.includes(after[root]);
    const own = sibs.filter((y) => y !== after[root]).map((y) => number(y.mark));
    const sameList = rootIn && left >= 0 && sibs.includes(after[left]);
    const write = (y: Item, n: number) => {
      const line = y.first - 1;
      out[line] = out[line].slice(0, y.indent.length) + `${n}${y.mark.slice(-1)}` + out[line].slice(y.indent.length + y.mark.length);
    };
    if (own.length >= 2 && own.every((n) => n === own[0])) {     // "1. 1. 1.": every item the same number
      if (rootIn) write(after[root], own[0]);
      return;
    }
    const start = Math.min(...own, ...(sameList && it.ordered ? [number(it.mark)] : []), ...(own.length ? [] : [it.ordered ? number(it.mark) : 1]));
    sibs.forEach((y, i) => write(y, start + i));
  };
  renumber(root);
  if (left >= 0 && (root < 0 || after[left].list !== after[root].list || after[left].parent !== after[root].parent)) renumber(left);

  const text = out.join("\n");
  return {
    text, line: at,
    map: (line, col) => {
      const j = origin.indexOf(line);
      if (j < 0) return { line: Math.min(line, out.length), col: 0 };
      return { line: j + 1, col: Math.max(0, Math.min(out[j].length, col + out[j].length - lines[line - 1].length)) };
    },
  };
}

/**
 * The keys: the item the caret's line is in goes up or down past its neighbour (Alt+↑/↓), in under the item above it
 * (Tab), or out to just after the item it's nested in (Shift+Tab, as Workflowy does: the items after it stay where
 * they are). `null` when the line isn't in a list; `"stay"` when it is but can't go that way.
 */
export function shiftItem(doc: string, line: number, how: "up" | "down" | "in" | "out"): Moved | "stay" | null {
  const items = listItems(doc);
  const d = itemAt(items, line);
  if (d < 0) return null;
  const it = items[d];
  const len = it.last - it.first + 1;
  const sibs = items.filter((x) => x.list === it.list && x.parent === it.parent);
  const k = sibs.indexOf(it);
  const prev = sibs[k - 1], next = sibs[k + 1];
  const target = {
    up: prev && { at: prev.first, depth: it.depth },
    down: next && { at: next.last + 1 - len, depth: it.depth },
    in: prev && { at: prev.last + 1, depth: it.depth + 1 },
    out: it.parent >= 0 && { at: items[it.parent].last + 1 - len, depth: it.depth - 1 },
  }[how];
  return (target && moveItem(doc, d, target.at, target.depth)) || "stay";
}
