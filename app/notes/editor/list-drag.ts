// Drag a list item by its bullet, checkbox or number, with everything nested under it, as in Workflowy. The mouse
// drags as soon as it moves; a finger holds still for a moment first, so a swipe that starts on a bullet still
// scrolls. A line shows where it lands, and sliding sideways while dragging picks how deep it goes. One drop is one
// change, so Undo takes it back. Nothing inside the editor is redrawn while dragging (the item is faded by a layer
// on top), so the finger's touch stays on the element it started on.
import { EditorSelection, Text } from "@codemirror/state";
import { ViewPlugin, type EditorView } from "@codemirror/view";
import { dragging, holdTaps } from "./live-preview";
import { diff, dropGaps, listItems, moveItem, type Gap, type Item, type Moved } from "./outline";
import { buzz } from "@/lib/native";

const HOLD_MS = 280;       // a finger still on a bullet this long picks the item up
const SLOP_PX = 8;         // a finger moving further first is a scroll; a mouse moving further is a drag
const STEP_PX = 30;        // sliding this far sideways while dragging is one level deeper (or out)
const EDGE_PX = 80;        // this near the top or bottom of the screen, the page scrolls

/** A move as one change, with the carets carried along to where their lines went. */
export function applyMove(view: EditorView, moved: Moved, userEvent: string) {
  const { state } = view;
  const next = Text.of(moved.text.split("\n"));
  const at = (pos: number) => {
    const line = state.doc.lineAt(pos);
    const m = moved.map(line.number, pos - line.from);
    return next.line(m.line).from + m.col;
  };
  view.dispatch({
    changes: diff(state.doc.toString(), moved.text),
    selection: EditorSelection.create(state.selection.ranges.map((r) => EditorSelection.range(at(r.anchor), at(r.head))), state.selection.mainIndex),
    userEvent, scrollIntoView: view.hasFocus,
  });
}

type Press = { id: number; x: number; y: number; touch: boolean; el: HTMLElement; timer: number };
type Drag = {
  doc: string; items: Item[]; d: number; gaps: Gap[]; x0: number; x: number; y: number; touch: boolean;
  choice: { gap: Gap; depth: number } | null; line: HTMLElement; shade: HTMLElement; frame: number;
};

export const listDrag = (readOnly: () => boolean) => ViewPlugin.fromClass(class {
  press: Press | null = null;
  drag: Drag | null = null;

  constructor(readonly view: EditorView) {
    view.contentDOM.addEventListener("pointerdown", this.down, true);
    view.contentDOM.addEventListener("contextmenu", this.menu);
  }

  destroy() {
    this.view.contentDOM.removeEventListener("pointerdown", this.down, true);
    this.view.contentDOM.removeEventListener("contextmenu", this.menu);
    this.end(false);
  }

  menu = (e: Event) => { if ((e.target as Element).closest?.(".cm-list-handle")) e.preventDefault(); };

  down = (e: PointerEvent) => {
    const el = (e.target as Element).closest?.(".cm-list-handle") as HTMLElement | null;
    if (!el || readOnly() || e.button !== 0 || this.press || this.drag) return;
    const touch = e.pointerType !== "mouse";
    this.press = { id: e.pointerId, x: e.clientX, y: e.clientY, touch, el, timer: touch ? window.setTimeout(() => this.start(), HOLD_MS) : 0 };
    addEventListener("pointermove", this.move, true);
    addEventListener("pointerup", this.up, true);
    addEventListener("pointercancel", this.cancel, true);
    addEventListener("keydown", this.key, true);
  };

  move = (e: PointerEvent) => {
    const p = this.press;
    if (!p || e.pointerId !== p.id) return;
    if (this.drag) {
      this.drag.x = e.clientX;
      this.drag.y = e.clientY;
      this.place();
      e.preventDefault();
    } else if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > (p.touch ? SLOP_PX : 4)) {
      if (p.touch) this.end(false);                              // a scroll, not a hold
      else this.start();
    }
  };

  up = (e: PointerEvent) => { if (this.press && e.pointerId === this.press.id) this.end(true); };
  cancel = () => this.end(false);
  key = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !this.drag) return;
    e.preventDefault();
    e.stopPropagation();
    this.end(false);
  };

  /** Picks the item up: works out where it can go, fades it, draws the drop line. */
  start() {
    const p = this.press;
    if (!p) return;
    const view = this.view;
    const doc = view.state.doc.toString();
    const items = listItems(doc);
    const line = view.state.doc.lineAt(view.posAtDOM(p.el)).number;
    const d = items.findIndex((it) => it.first === line);
    if (d < 0) return this.end(false);
    holdTaps();                                                  // the tap that ends this gesture isn't a tick
    if (p.touch) buzz(12);
    const make = (cls: string) => document.body.appendChild(Object.assign(document.createElement("div"), { className: cls }));
    this.drag = {
      doc, items, d, gaps: dropGaps(doc, items, d), x0: p.x, x: p.x, y: p.y, touch: p.touch, choice: null,
      line: make("list-drop"), shade: make("list-drag-shade"), frame: 0,
    };
    document.documentElement.classList.add("list-dragging");
    dragging.on = true;
    this.place();
    this.scroll();
  }

  /** The client-x of an item's mark, and where the mark of an item nested under it goes. */
  markX(i: number) {
    const it = this.drag!.items[i];
    const from = this.view.state.doc.line(it.first).from + it.indent.length;
    return this.view.coordsAtPos(from, 1)?.left ?? this.view.contentDOM.getBoundingClientRect().left;
  }

  depthX(g: Gap, depth: number) {
    const { items } = this.drag!;
    for (let k = g.above; k >= 0; k = items[k].parent) if (items[k].depth === depth) return this.markX(k);
    if (g.above >= 0) {
      const a = items[g.above];
      return this.markX(g.above) + this.view.defaultCharacterWidth * (a.mark.length + Math.max(1, a.space.length));
    }
    return g.below >= 0 ? this.markX(g.below) : this.view.contentDOM.getBoundingClientRect().left;
  }

  /** The nearest gap to the pointer, the depth its sideways slide asks for, and the drop line there. */
  place() {
    const s = this.drag;
    if (!s) return;
    const view = this.view, doc = view.state.doc;
    const top = view.documentTop;
    const yAbove = (line: number) => (line <= doc.lines ? view.lineBlockAt(doc.line(line).from).top : view.lineBlockAt(doc.length).bottom) + top;
    const it = s.items[s.d];
    let best: { gap: Gap; y: number } | null = null;
    for (const gap of s.gaps) {
      const ys = gap.line === it.first ? [yAbove(it.first), yAbove(it.last + 1)] : [yAbove(gap.line)];
      for (const y of ys) if (!best || Math.abs(y - s.y) < Math.abs(best.y - s.y)) best = { gap, y };
    }
    if (!best) return;
    const depth = Math.max(best.gap.min, Math.min(best.gap.max, it.depth + Math.round((s.x - s.x0) / STEP_PX)));
    s.choice = { gap: best.gap, depth };
    const left = this.depthX(best.gap, depth);
    const right = view.contentDOM.getBoundingClientRect().right;
    Object.assign(s.line.style, { left: `${left}px`, top: `${best.y - 1}px`, width: `${Math.max(24, right - left)}px` });
    const from = view.lineBlockAt(doc.line(it.first).from), to = view.lineBlockAt(doc.line(it.last).from);
    const box = view.contentDOM.getBoundingClientRect();
    Object.assign(s.shade.style, { left: `${box.left - 4}px`, top: `${from.top + top}px`, width: `${box.width + 8}px`, height: `${to.bottom - from.top}px` });
  }

  /** Near the top or bottom of the screen the page scrolls, faster the closer the finger gets. */
  scroll = () => {
    const s = this.drag;
    if (!s) return;
    const bottom = (window.visualViewport?.height ?? innerHeight) - EDGE_PX - 56;     // above the toolbar
    const dy = s.y < EDGE_PX ? -(EDGE_PX - s.y) / 4 : s.y > bottom ? (s.y - bottom) / 4 : 0;
    if (dy) {
      scrollBy(0, Math.max(-24, Math.min(24, dy)));
      this.place();
    }
    s.frame = requestAnimationFrame(this.scroll);
  };

  /** Drops it where the line is (`drop`), or puts it back. */
  end(drop: boolean) {
    const p = this.press, s = this.drag;
    this.press = null;
    this.drag = null;
    if (p) clearTimeout(p.timer);
    removeEventListener("pointermove", this.move, true);
    removeEventListener("pointerup", this.up, true);
    removeEventListener("pointercancel", this.cancel, true);
    removeEventListener("keydown", this.key, true);
    if (!s) return;
    cancelAnimationFrame(s.frame);
    s.line.remove();
    s.shade.remove();
    document.documentElement.classList.remove("list-dragging");
    dragging.on = false;
    holdTaps();
    if (!drop || !s.choice || this.view.state.doc.toString() !== s.doc) return;
    const moved = moveItem(s.doc, s.d, s.choice.gap.at, s.choice.depth);
    if (moved) applyMove(this.view, moved, "move.drop");
  }
});
