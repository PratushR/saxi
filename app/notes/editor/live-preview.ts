// Live preview, the way Obsidian does it on CodeMirror 6: the note stays the Markdown he typed, and decorations draw
// it formatted. Marks (#, **, [[ ]], "> ") are hidden everywhere except on the lines the cursor is on, so what you're
// editing is plain text and everything else reads like a page. A list's bullet, checkbox or number stays drawn on
// that line too, unless the cursor is in it, as in Obsidian; they're what a drag picks an item up by (list-drag.ts).
// Checkboxes and links are small widgets that tick or open on a tap, without moving the cursor or opening the keyboard.
import { syntaxTree } from "@codemirror/language";
import type { EditorState, Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";

export type LinkTarget = { href: string } | { wiki: string };
export type PreviewOptions = {
  readOnly: boolean;
  canLink: (title: string) => boolean;
  open: (target: LinkTarget) => void;
};

/** Set by list-drag.ts while an item is being dragged: the handle's own touchmove listener then stops the scroll. */
export const dragging = { on: false };

/**
 * A finger on a handle can become a drag, so a touchmove that starts on one must be able to stop the page scrolling.
 * The listener sits on the handle alone (not passive): a touch anywhere else in the note scrolls without waiting.
 */
const handleTouch = (el: HTMLElement) => el.addEventListener("touchmove", (e) => { if (dragging.on) e.preventDefault(); }, { passive: false });

// A drag that started on a checkbox ends with a tap or click on whatever is under the finger then: not a tick.
let tapsHeldUntil = 0;
export const holdTaps = () => { tapsHeldUntil = Date.now() + 350; };

/** A tap (no drag) on a widget runs `act` and nothing else: no caret, no keyboard. Mouse clicks too. */
export function onTap(el: HTMLElement, act: () => void) {
  let start: { x: number; y: number } | null = null;
  const run = () => { if (Date.now() > tapsHeldUntil) act(); };
  el.addEventListener("touchstart", (e) => { start = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }, { passive: true });
  el.addEventListener("touchend", (e) => {
    const t = e.changedTouches[0];
    if (start && Math.hypot(t.clientX - start.x, t.clientY - start.y) < 10) {
      e.preventDefault();                        // no emulated mouse events: the editor doesn't take focus
      run();
    }
    start = null;
  });
  el.addEventListener("mousedown", (e) => e.preventDefault());
  el.addEventListener("click", (e) => { e.preventDefault(); run(); });
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly readOnly: boolean) { super(); }
  eq(o: CheckboxWidget) { return o.checked === this.checked && o.readOnly === this.readOnly; }
  toDOM(view: EditorView) {
    const el = document.createElement("span");
    el.className = `cm-check cm-list-handle${this.checked ? " cm-check-on" : ""}`;
    handleTouch(el);
    el.setAttribute("role", "checkbox");
    el.setAttribute("aria-checked", String(this.checked));
    el.setAttribute("aria-label", this.checked ? "Done" : "Not done");
    if (this.checked) el.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
    if (!this.readOnly) onTap(el, () => toggleTaskAt(view, view.posAtDOM(el)));
    return el;
  }
  ignoreEvent() { return true; }
}

/** A heading's anchor as GitHub and LLM-written contents lists make it: "0. The one-page version" → "0-the-one-page-version". */
export const slug = (heading: string) =>
  heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");

/** Scrolls to the heading a "#anchor" link names; nothing when the note has none. */
function jumpToHeading(view: EditorView, anchor: string) {
  const want = decodeURIComponent(anchor).toLowerCase();
  let at = -1;
  syntaxTree(view.state).iterate({
    enter: (n) => {
      if (at > -1) return false;
      if (!/^(ATX|Setext)Heading\d$/.test(n.name)) return;
      const text = view.state.doc.sliceString(n.from, n.to).replace(/^#+\s*|\s*#*\s*$/g, "").split("\n")[0];
      if (slug(text) === want) at = n.from;
      return false;
    },
  });
  if (at > -1) view.dispatch({ effects: EditorView.scrollIntoView(at, { y: "start", yMargin: 80 }) });
}

class LinkWidget extends WidgetType {
  constructor(readonly label: string, readonly target: LinkTarget, readonly missing: boolean, readonly open: PreviewOptions["open"]) { super(); }
  eq(o: LinkWidget) { return o.label === this.label && JSON.stringify(o.target) === JSON.stringify(this.target) && o.missing === this.missing; }
  toDOM(view: EditorView) {
    const el = document.createElement("span");
    el.className = this.missing ? "cm-link cm-link-missing" : "cm-link";
    el.textContent = this.label;
    const t = this.target;
    // A contents list's link ("#1-why-estate-law") goes to that heading in this note (his note, 6 Nov: links "just
    // expand into ugly markdown"); before, it was a dead link and a tap put the cursor in it.
    if ("href" in t && t.href.startsWith("#")) onTap(el, () => jumpToHeading(view, t.href.slice(1)));
    else if (!this.missing) onTap(el, () => this.open(t));
    return el;
  }
  ignoreEvent() { return true; }
}

/** A list's bullet, or its number ("3."): drawn as the mark, and the handle a drag picks the item up by. */
class MarkWidget extends WidgetType {
  constructor(readonly text: string) { super(); }
  eq(o: MarkWidget) { return o.text === this.text; }
  toDOM() {
    const el = document.createElement("span");
    el.className = `${this.text === "•" ? "cm-bullet" : "cm-num"} cm-list-handle`;
    handleTouch(el);
    el.textContent = this.text;
    el.addEventListener("mousedown", (e) => e.preventDefault());   // a press is a drag, never a text selection
    return el;
  }
}

/** Copy, on a code block's opening ``` line (his note of 5 Nov, as in Obsidian): copies the code inside, no caret moved. */
class CopyWidget extends WidgetType {
  constructor(readonly code: string) { super(); }
  eq(o: CopyWidget) { return o.code === this.code; }
  toDOM() {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "cm-copy";
    el.setAttribute("aria-label", "Copy the code");
    const icon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';
    const label = (text: string) => { el.innerHTML = `${icon}<span>${text}</span>`; };
    label("Copy");
    onTap(el, () => {
      void navigator.clipboard?.writeText(this.code).then(() => { label("Copied"); setTimeout(() => label("Copy"), 1500); }, () => {});
    });
    return el;
  }
  ignoreEvent() { return true; }
}

class RuleWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-hr";
    return el;
  }
}

/** Ticks or unticks the checkbox on the line that holds `pos`. */
export function toggleTaskAt(view: EditorView, pos: number) {
  const line = view.state.doc.lineAt(pos);
  const m = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+)\[([ xX])\]/.exec(line.text);
  if (!m) return;
  const at = line.from + m[1].length + 1;
  view.dispatch({ changes: { from: at, to: at + 1, insert: m[2] === " " ? "x" : " " } });
}

const hide = Decoration.replace({});
const mark = (cls: string) => Decoration.mark({ class: cls });

/** The decorations for one state. Lines the selection touches (while the editor has focus) show their raw Markdown. */
export function previewDecorations(state: EditorState, focused: boolean, opts: PreviewOptions): DecorationSet {
  const doc = state.doc;
  const active = new Set<number>();
  if (focused) {
    for (const r of state.selection.ranges) {
      for (let l = doc.lineAt(r.from).number; l <= doc.lineAt(r.to).number; l++) active.add(l);
    }
  }
  const live = (from: number, to: number) => {
    for (let l = doc.lineAt(from).number; l <= doc.lineAt(to).number; l++) if (active.has(l)) return true;
    return false;
  };
  const touching = (from: number, to: number) => focused && state.selection.ranges.some((r) => r.from <= to && r.to >= from);
  const out: Range<Decoration>[] = [];
  const lines = (from: number, to: number, cls: string) => {
    for (let l = doc.lineAt(from).number; l <= doc.lineAt(to).number; l++) out.push(Decoration.line({ class: cls }).range(doc.line(l).from));
  };
  // A mark and the space after it ("# ", "> "), never past the end of its line.
  const hideWithSpace = (n: { from: number; to: number }) => {
    const end = Math.min(doc.lineAt(n.from).to, n.to + (doc.sliceString(n.to, n.to + 1) === " " ? 1 : 0));
    if (end > n.from) out.push(hide.range(n.from, end));
  };
  const linkWidget = (from: number, to: number, label: string, target: LinkTarget, missing = false) => {
    if (live(from, to)) out.push(mark("cm-link-raw").range(from, to));
    else out.push(Decoration.replace({ widget: new LinkWidget(label || ("href" in target ? target.href : target.wiki), target, missing, opts.open) }).range(from, to));
  };

  syntaxTree(state).iterate({
    enter: (ref) => {
      const n: SyntaxNode = ref.node;
      const name = n.name;
      const heading = /^(ATX|Setext)Heading(\d)$/.exec(name);
      if (heading) {
        lines(n.from, n.from, `cm-h cm-h${heading[2]}`);
        if (heading[1] === "ATX" && !live(n.from, n.to)) {
          for (const m of n.getChildren("HeaderMark")) {
            if (m.from === n.from) hideWithSpace(m);
            else out.push(hide.range(doc.sliceString(m.from - 1, m.from) === " " ? m.from - 1 : m.from, m.to));   // "# Title #"
          }
        }
        return;
      }
      switch (name) {
        case "StrongEmphasis": case "Emphasis": case "Strikethrough": case "InlineCode": {
          out.push(mark({ StrongEmphasis: "cm-strong", Emphasis: "cm-em", Strikethrough: "cm-strike", InlineCode: "cm-icode" }[name]).range(n.from, n.to));
          if (!live(n.from, n.to)) {
            for (const m of n.getChildren(name === "InlineCode" ? "CodeMark" : name === "Strikethrough" ? "StrikethroughMark" : "EmphasisMark")) {
              out.push(hide.range(m.from, m.to));
            }
          }
          return;
        }
        case "Link": {
          const marks = n.getChildren("LinkMark");
          const url = n.getChild("URL");
          if (marks.length < 2 || !url) return;
          const href = doc.sliceString(url.from, url.to);
          const label = doc.sliceString(marks[0].to, marks[1].from);
          linkWidget(n.from, n.to, label, { href }, !/^(https?:|mailto:|note:|#)/i.test(href));    // other schemes: shown, not opened
          return false;
        }
        case "URL": {
          if (n.parent?.name === "Link" || n.parent?.name === "Image") return;
          const href = doc.sliceString(n.from, n.to);
          if (/^(https?:\/\/|www\.)/i.test(href)) linkWidget(n.from, n.to, href, { href: href.startsWith("www.") ? `https://${href}` : href });
          return;
        }
        case "WikiLink": {
          const title = doc.sliceString(n.from + 2, n.to - 2).trim();
          linkWidget(n.from, n.to, title, { wiki: title }, !opts.canLink(title));
          return false;
        }
        case "ListItem": {
          const task = n.getChild("Task");
          const marker = task?.getChild("TaskMarker");
          const listMark = n.getChild("ListMark");
          const ordered = n.parent?.name === "OrderedList";
          if (listMark && ordered && !touching(listMark.from, listMark.to)) {
            out.push(Decoration.replace({ widget: new MarkWidget(doc.sliceString(listMark.from, listMark.to)) }).range(listMark.from, listMark.to));
          }
          if (task && marker) {
            const checked = /x/i.test(doc.sliceString(marker.from, marker.to));
            const from = !ordered && listMark ? listMark.from : marker.from;
            const to = Math.min(doc.lineAt(marker.from).to, marker.to + (doc.sliceString(marker.to, marker.to + 1) === " " ? 1 : 0));
            if (!touching(from, to - 1)) out.push(Decoration.replace({ widget: new CheckboxWidget(checked, opts.readOnly) }).range(from, to));
            if (checked && to < task.to) out.push(mark("cm-done").range(to, task.to));
          } else if (listMark && !ordered && !touching(listMark.from, listMark.to)) {
            out.push(Decoration.replace({ widget: new MarkWidget("•") }).range(listMark.from, listMark.to));
          }
          return;
        }
        case "Blockquote":
          lines(n.from, n.to, "cm-quote");
          return;
        case "QuoteMark":
          if (!live(n.from, n.to)) hideWithSpace(n);
          return;
        case "FencedCode": {
          lines(n.from, n.to, "cm-codeblock");
          lines(n.from, n.from, "cm-fence");
          if (doc.lineAt(n.to).number > doc.lineAt(n.from).number && /^\s*(```|~~~)/.test(doc.lineAt(n.to).text)) lines(n.to, n.to, "cm-fence");
          const code = n.getChild("CodeText");
          if (code) out.push(Decoration.widget({ widget: new CopyWidget(doc.sliceString(code.from, code.to)), side: 1 }).range(doc.lineAt(n.from).to));
          return false;
        }
        case "Table":
          lines(n.from, n.to, "cm-table");
          return false;
        case "HorizontalRule":
          if (!live(n.from, n.to)) out.push(Decoration.replace({ widget: new RuleWidget() }).range(n.from, n.to));
          return;
      }
    },
  });
  return Decoration.set(out, true);
}

/** The editor extension: recomputes as you type, move the cursor, or focus and leave the note. */
export function livePreview(opts: () => PreviewOptions) {
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = previewDecorations(view.state, view.hasFocus, opts());
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.focusChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) {
        this.decorations = previewDecorations(u.state, u.view.hasFocus, opts());
      }
    }
  }, { decorations: (v) => v.decorations });
}
