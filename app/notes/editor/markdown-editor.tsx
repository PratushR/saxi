"use client";

import { useEffect, useImperativeHandle, useRef, useState } from "react";
import { defaultKeymap, history, historyKeymap, redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { markdownKeymap } from "@codemirror/lang-markdown";
import { Annotation, Compartment, EditorState, Text, Transaction } from "@codemirror/state";
import { EditorView, keymap, placeholder as placeholderText } from "@codemirror/view";
import { completeLink, insertAt, typedLink } from "@/lib/notes/model";
import { localDay } from "@/lib/time";
import { headingFolds } from "./fold";
import { backtick, formatState, setLines, toggleInline, type Format, type InlineMark, type LineKind } from "./format";
import { applyMove, listDrag } from "./list-drag";
import { livePreview, type PreviewOptions } from "./live-preview";
import { notesMarkdown } from "./markdown-lang";
import { diff, shiftItem } from "./outline";
import { reshapeSoon, tables } from "./tables";

/** What the note page asks of the editor: the toolbar, the mic and the [[ suggestions. */
export type EditorHandle = {
  focus: () => void;
  /** Dictated words: at the cursor when the editor was the last place he tapped, else at the end of the note. */
  insert: (text: string, atCursor: boolean) => void;
  line: (kind: LineKind) => void;
  inline: (mark: InlineMark) => void;
  /** The list item the cursor is in, moved in under the one above or out (the phone's Tab and Shift+Tab). */
  shift: (how: "in" | "out") => void;
  startLink: () => void;
  completeLink: (title: string) => void;
  undo: () => void;
  redo: () => void;
};

/** Whether there's something to undo or redo, for the toolbar's arrows. */
export type History = { undo: boolean; redo: boolean };

const fromOutside = Annotation.define<boolean>();          // a change that came from elsewhere (sync, restore), not typing
const readOnlyExt = (ro: boolean) => [EditorState.readOnly.of(ro), EditorView.editable.of(!ro)];

/** Today's date (YYYY-MM-DD, Saxi's day: before 04:00 is still yesterday) where the cursor is, like Ctrl+R in his Obsidian. */
const insertToday = (view: EditorView) => {
  if (view.state.readOnly) return false;
  view.dispatch(view.state.replaceSelection(localDay()), { userEvent: "input.type", scrollIntoView: true });
  return true;
};

/** A list key: the item the caret is in moves (outline.ts). Outside a list, or with several lines selected, the key does what it did. */
const listKey = (how: "up" | "down" | "in" | "out") => (view: EditorView) => {
  const { state } = view;
  const sel = state.selection.main;
  if (state.readOnly || state.doc.lineAt(sel.from).number !== state.doc.lineAt(sel.to).number) return false;
  const moved = shiftItem(state.doc.toString(), state.doc.lineAt(sel.head).number, how);
  if (moved === null) return false;
  if (moved !== "stay") applyMove(view, moved, "move.line");
  return true;
};

/** Ctrl+B, Ctrl+I: bold or italic on, or off when the cursor is already in it. */
const markKey = (mark: InlineMark) => (view: EditorView) => {
  if (view.state.readOnly) return false;
  view.dispatch(toggleInline(view.state, mark));
  return true;
};

const LIST_KEYS = [
  { key: "Alt-ArrowUp", run: listKey("up") }, { key: "Alt-ArrowDown", run: listKey("down") },
  { key: "Ctrl-Shift-ArrowUp", run: listKey("up") }, { key: "Ctrl-Shift-ArrowDown", run: listKey("down") },   // Obsidian Outliner's keys
  { key: "Tab", run: listKey("in") }, { key: "Shift-Tab", run: listKey("out") },
  { key: "Mod-r", run: insertToday, preventDefault: true },
  { key: "Mod-b", run: markKey("**") }, { key: "Mod-i", run: markKey("*") },
];

const theme = EditorView.theme({
  "&": { fontSize: "16px", color: "inherit", backgroundColor: "transparent" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "1.65", overflow: "visible" },
  // min-width 0: a flex item is as wide as its widest child by default, so a wide table stretched every line of the
  // note and the whole note scrolled sideways on the phone (his note, 6 Nov). Now only the table's box scrolls.
  ".cm-content": { padding: "0 0 2rem", caretColor: "var(--primary)", minWidth: "0" },
  ".cm-line": { padding: "0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--primary)", borderLeftWidth: "2px" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "color-mix(in srgb, var(--primary) 22%, transparent)" },
  ".cm-placeholder": { color: "var(--muted-foreground)" },
});

let warmed = false;

/**
 * Builds and drops a throwaway editor once, when the browser is idle (Notes calls it on opening, under the intro): the
 * first note opened after the app starts then doesn't pay for the browser readying the editor's code (~0.6 s of the
 * 0.85 s that opening took on a phone-speed CPU, against 0.24 s for the next one; 2026-10-20).
 */
export function warmEditor() {
  if (warmed) return;
  warmed = true;
  const run = () => {
    const parent = Object.assign(document.createElement("div"), { className: "note-editor" });
    parent.style.cssText = "position:fixed;left:-10000px;top:0;width:360px;visibility:hidden;pointer-events:none";
    document.body.appendChild(parent);
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: Text.of(["# Warm", "", "Some **bold**, *italic* and [[a link]].", "- [ ] a task", "- a bullet", "  - nested", "1. one", "> quote"]),
        extensions: [history(), keymap.of([...LIST_KEYS, ...markdownKeymap, ...defaultKeymap, ...historyKeymap]), notesMarkdown(),
          EditorView.lineWrapping, theme, livePreview(() => ({ readOnly: false, canLink: () => true, open: () => {} })), listDrag(() => false)],
      }),
    });
    formatState(view.state);
    view.destroy();
    parent.remove();
  };
  if ("requestIdleCallback" in window) requestIdleCallback(run, { timeout: 4000 });
  else setTimeout(run, 1500);
}

/**
 * A note's text, live: formatted as you read it, raw Markdown only on the line you're typing on (live-preview.ts).
 * Every keystroke goes to `onChange` (the note saves as you type); a changed `value` from elsewhere (another device,
 * a transcript arriving, Restore) replaces the text without being echoed back, and Undo never takes it back.
 * List items move as an outline: dragged by their bullet, checkbox or number (list-drag.ts), or with the list keys.
 */
export function MarkdownEditor({ noteId, value, onChange, readOnly, placeholder, autoFocus, preview, onFocusChange, onLinkQuery, onHistory, onFormat, ref }: {
  /** Its folded headings are kept under this id, on this device (fold.ts). */
  noteId: string;
  value: string;
  onChange: (text: string) => void;
  readOnly: boolean;
  placeholder: string;
  autoFocus: boolean;
  preview: () => PreviewOptions;
  onFocusChange: (focused: boolean) => void;
  onLinkQuery: (typed: string | null) => void;
  onHistory: (h: History) => void;
  /** What's on where the cursor is, for the toolbar's buttons. */
  onFormat: (f: Format) => void;
  ref?: React.Ref<EditorHandle>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // Texts this editor reported lately, newest last. On the phone the keyboard's text arrives outside React's own
  // events, so React can render the note a keystroke or two late; such a render is our own text coming back, never
  // a change from elsewhere. Taking it for one rewrote the note under the cursor (before CP-42 the whole note, which
  // dropped the cursor at the start).
  const mine = useRef<string[]>([value]);
  const latest = useRef({ onChange, preview, onFocusChange, onLinkQuery, onHistory, onFormat, readOnly });
  useEffect(() => { latest.current = { onChange, preview, onFocusChange, onLinkQuery, onHistory, onFormat, readOnly }; });
  const [readOnlyConf] = useState(() => new Compartment());

  useEffect(() => {
    let reported = { undo: false, redo: false };
    let shown = "";
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          history(),
          keymap.of([...LIST_KEYS, ...markdownKeymap, ...defaultKeymap, ...historyKeymap]),   // Enter continues a list or checklist
          notesMarkdown(),
          EditorView.lineWrapping,
          placeholderText(placeholder),
          theme,
          livePreview(() => latest.current.preview()),
          tables((target) => latest.current.preview().open(target)),
          headingFolds(noteId),
          listDrag(() => latest.current.readOnly),
          EditorView.inputHandler.of((view, from, _to, text) => {   // ` over a selection wraps it (format.ts)
            if (text.includes("\n")) reshapeSoon(view, from, text);      // the phone keyboard's clipboard: no paste event
            const spec = text === "`" ? backtick(view.state) : null;
            if (spec) view.dispatch(spec);
            return spec !== null;
          }),
          readOnlyConf.of(readOnlyExt(readOnly)),
          EditorView.contentAttributes.of({ "aria-label": "Note", autocapitalize: "sentences", autocorrect: "on", spellcheck: "true" }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged && !u.transactions.some((t) => t.annotation(fromOutside))) {
              const text = u.state.doc.toString();
              mine.current.push(text);
              if (mine.current.length > 200) mine.current.shift();
              latest.current.onChange(text);
            }
            if (u.focusChanged) latest.current.onFocusChange(u.view.hasFocus);
            if (u.docChanged || u.selectionSet || u.focusChanged) {
              latest.current.onLinkQuery(u.view.hasFocus ? typedLink(u.state.doc.toString(), u.state.selection.main.head) : null);
            }
            const h = { undo: undoDepth(u.state) > 0, redo: redoDepth(u.state) > 0 };
            if (h.undo !== reported.undo || h.redo !== reported.redo) latest.current.onHistory((reported = h));
            if (u.docChanged || u.selectionSet || u.focusChanged) {
              const f = formatState(u.state);
              if (JSON.stringify(f) !== shown) { shown = JSON.stringify(f); latest.current.onFormat(f); }
            }
          }),
        ],
      }),
    });
    view.current = v;
    if (autoFocus) {
      v.dispatch({ selection: { anchor: v.state.doc.length } });
      v.focus();
    }
    return () => {
      v.destroy();
      view.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one editor per note page; later changes arrive below
  }, []);

  useEffect(() => {
    const v = view.current;
    if (!v || value === v.state.doc.toString() || mine.current.includes(value)) return;
    mine.current.push(value);
    // Only the part that changed, so the caret and the Undo steps around it stay where they were.
    v.dispatch({ changes: diff(v.state.doc.toString(), value), annotations: [fromOutside.of(true), Transaction.addToHistory.of(false)] });
  }, [value]);

  useEffect(() => {
    view.current?.dispatch({ effects: readOnlyConf.reconfigure(readOnlyExt(readOnly)) });
  }, [readOnly, readOnlyConf]);

  useImperativeHandle(ref, () => {
    const replace = (next: { value: string; caret: number }) => {
      const v = view.current!;
      v.dispatch({ changes: diff(v.state.doc.toString(), next.value), selection: { anchor: next.caret }, scrollIntoView: true });
      v.focus();
    };
    return {
      focus: () => view.current?.focus(),
      insert(text, atCursor) {
        const v = view.current;
        if (!v) return;
        const doc = v.state.doc.toString();
        if (atCursor) {
          const { from, to } = v.state.selection.main;
          replace(insertAt(doc, from, to, text));
        } else {
          const next = doc.trim() ? `${doc.replace(/\s+$/, "")}\n\n${text.trim()}` : text.trim();
          v.dispatch({ changes: diff(doc, next), selection: { anchor: next.length } });
        }
      },
      line(kind) {
        const v = view.current;
        if (v) v.dispatch(setLines(v.state, kind));
      },
      inline(mark) {
        const v = view.current;
        if (v) v.dispatch(toggleInline(v.state, mark));
      },
      shift(how) {
        const v = view.current;
        if (v) listKey(how)(v);
      },
      startLink() {
        const v = view.current;
        if (!v) return;
        const { from, to } = v.state.selection.main;            // selected text becomes the start of the link
        v.dispatch({ changes: { from, insert: "[[" }, selection: { anchor: to + 2 } });
        v.focus();
      },
      completeLink(title) {
        const v = view.current;
        if (v) replace(completeLink(v.state.doc.toString(), v.state.selection.main.head, title));
      },
      undo: () => { if (view.current) undo(view.current); },
      redo: () => { if (view.current) redo(view.current); },
    };
  }, []);

  // A tap on the empty space under the text puts the cursor at the end, as in a page.
  return (
    <div ref={host} className="note-editor min-h-[30dvh]" onClick={(e) => {
      const v = view.current;
      if (!v || readOnly || e.target !== e.currentTarget) return;
      v.dispatch({ selection: { anchor: v.state.doc.length } });
      v.focus();
    }} />
  );
}
