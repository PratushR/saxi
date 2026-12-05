"use client";

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ChevronRightIcon } from "lucide-react";
import { connectionsOf, isNew, mapBranches, titleOf, type Branch, type Note } from "@/lib/notes/model";
import { FirstVisitGuide } from "@/components/guides";
import { cn } from "@/lib/utils";
import type { Ctx } from "./home";
import { Markdown } from "./markdown-view";
import { dayWord } from "./ui";
import { buzz } from "@/lib/native";

// Which branches are folded (held shut), kept on this device like the outline's open rows. Everything starts open.
const CLOSED = "saxi:notes-map-closed";
const foldListeners = new Set<() => void>();
let foldMemory = "[]";
const readFolds = () => { try { return localStorage.getItem(CLOSED) ?? foldMemory; } catch { return foldMemory; } };

function useFolds() {
  const raw = useSyncExternalStore((cb) => { foldListeners.add(cb); return () => { foldListeners.delete(cb); }; }, readFolds, () => "[]");
  let closed: string[] = [];
  try { closed = JSON.parse(raw); } catch { /* a bad value: all open */ }
  const toggle = (id: string) => {
    foldMemory = JSON.stringify(closed.includes(id) ? closed.filter((x) => x !== id) : [...closed, id]);
    try { localStorage.setItem(CLOSED, foldMemory); } catch { /* private window: kept in memory */ }
    foldListeners.forEach((l) => l());
  };
  return { raw, isClosed: (id: string) => closed.includes(id), toggle };
}

const HOVER_MS = 160;    // the pointer rests on a note this long before its preview shows
const HOLD_MS = 380;     // a finger on a note this long shows it instead of opening it

const WIDE = 560;        // from this width the map has room for a mind map's sideways fans (the CSS @container agrees)

/**
 * The stems from a pill to each of its notes and subtopics' pills, drawn onto each branch's SVG once laid out. Wide: a fan from the pill's
 * right edge, the pill in the middle of its notes. Narrow (the phone): from under the pill, down and round into each
 * note; the curves overlap into one trunk that thins as it goes, so a long topic still starts at its pill.
 * Every measurement comes first, then every path: a path written between two measurements makes the browser lay the
 * page out again, once per note (that was most of the 0.8 s freeze on coming back to the map, 2026-10-20).
 */
function drawStems(map: HTMLElement) {
  if (!map.clientWidth) return;                          // not on screen
  const wide = map.clientWidth >= WIDE;
  const plans = [...map.querySelectorAll<HTMLElement>(".map-branch")].map((branch) => ({
    box: branch.getBoundingClientRect(),
    hub: branch.querySelector(":scope > .map-hub")?.getBoundingClientRect(),
    leaves: [...branch.querySelectorAll(":scope > .map-leaves > li > .map-branch > .map-hub, :scope > .map-leaves > li > .map-leaf")].map((l) => l.getBoundingClientRect()),
    paths: [...branch.querySelectorAll(":scope > .map-stems path")],
  }));
  for (const { box, hub, leaves, paths } of plans) {
    if (!hub) continue;
    const [x0, y0] = wide ? [hub.right - box.left, hub.top + hub.height / 2 - box.top] : [hub.left - box.left + 20, hub.bottom - box.top];
    leaves.forEach((r, i) => {
      const [x1, y1] = [r.left - box.left, r.top + r.height / 2 - box.top];
      const bend = (x1 - x0) * 0.62;
      paths[i]?.setAttribute("d", wide
        ? `M${x0},${y0} C${x0 + bend},${y0} ${x1 - bend},${y1} ${x1},${y1}`
        : `M${x0},${y0} L${x0},${y1 - 16} C${x0},${y1 - 4} ${x0 + 4},${y1} ${x0 + 16},${y1} L${x1},${y1}`);
    });
  }
}

// The map draws itself in (stems, then notes) the first time it's seen in a session only: replaying it on every
// return to Home made the phone redo the work and wait for it each time.
let introPlayed = false;

type Tie = { d: string; kind: string };
type Focus = { id: string; pinned: boolean; ties: Tie[]; linked: Set<string>; card: { left: number; top: number } | null };

/** A note's text for its preview: the start of it, cut at a line end. */
const excerpt = (body: string) => {
  if (body.length <= 900) return body;
  const cut = body.lastIndexOf("\n", 900);
  return body.slice(0, cut > 300 ? cut : 900);
};

/**
 * A note's preview: title, where it lives, when it was edited, the start of its text. Its ties show only as the
 * strings on the map. `onOpen`: the phone's held preview, tappable.
 */
function Preview({ ctx, note, className, style, onOpen }: { ctx: Ctx; note: Note; className: string; style?: React.CSSProperties; onOpen?: () => void }) {
  const place = ctx.topicName(ctx.lib.meta.get(note.id)?.topic_id) ?? (isNew(ctx.lib, note) ? "New" : "Other notes");
  return (
    <div className={cn("map-card", className)} style={style} role={onOpen ? "button" : undefined} onClick={onOpen}>
      <p className="flex items-start gap-2 text-[15px] leading-snug font-semibold">
        <span className="min-w-0 flex-1">{titleOf(ctx.lib, note) || "Empty note"}</span>
        {onOpen && <ChevronRightIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
      </p>
      <p className="mt-0.5 text-xs text-muted-foreground">{place} · {dayWord(note.updated_at)}</p>
      {note.body.trim() && <div className="map-card-body"><Markdown text={excerpt(note.body)} className="md-compact" /></div>}
    </div>
  );
}

/**
 * Notes as a mind map, a tree (his ask, 31 Oct): each topic a soft pill in its colour, its subtopics as smaller pills
 * and its notes as bubbles, all on curved stems (New, threads and Other notes too), over a faint dotted canvas. Hold a
 * pill to fold what's under it (it shows how many notes it holds) or unfold it again; a tap opens its topic with the
 * librarian's summary. Rest the pointer on a note (laptop), or hold it (phone): the notes it's tied to (links, the
 * librarian's related notes, threads) light up on glowing strings, the rest fades, and a preview shows; a tap opens it.
 */
export function MapView({ ctx, className }: { ctx: Ctx; className?: string }) {
  const branches = mapBranches(ctx.lib);
  const folds = useFolds();
  const box = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  const press = useRef<{ x: number; y: number; held: boolean } | null>(null);
  const hubPress = useRef<{ x: number; y: number; held: boolean } | null>(null);
  const lifted = useRef(-1e9);    // when the finger that held a note let go (event time)
  const [focus, setFocus] = useState<Focus | null>(null);
  const [intro] = useState(() => !introPlayed);
  useEffect(() => { introPlayed = true; }, []);
  const shapeOf = (b: Branch): string => `${b.kind}${b.topic?.id ?? ""}:${b.notes.map((n) => `${n.id}${titleOf(ctx.lib, n)}`).join(",")}[${b.subtopics.map(shapeOf).join("|")}]`;
  const shape = branches.map(shapeOf).join("|") + folds.raw;

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const draw = () => drawStems(el);
    draw();
    const resize = new ResizeObserver(draw);
    resize.observe(el);
    return () => resize.disconnect();
  }, [shape]);

  /** Lights up a note's ties: strings from its bubble to each tied note's, bulging out to the right. */
  const show = (note: Note, leaf: HTMLElement, pinned: boolean) => {
    const el = box.current;
    if (!el) return;
    const c = el.getBoundingClientRect(), from = leaf.getBoundingClientRect();
    const [x1, y1] = [from.right - c.left, from.top + from.height / 2 - c.top];
    const ties: Tie[] = [];
    const linked = new Set<string>();
    for (const t of connectionsOf(ctx.lib, note)) {
      const to = el.querySelector<HTMLElement>(`.map-leaf[data-id="${t.note.id}"]`)?.getBoundingClientRect();
      if (!to) continue;
      linked.add(t.note.id);
      const [x2, y2] = [to.right - c.left, to.top + to.height / 2 - c.top];
      const bulge = Math.min(c.width - 6, Math.max(x1, x2) + 28 + Math.min(90, Math.abs(y2 - y1) / 5));
      ties.push({ d: `M${x1},${y1} C${bulge},${y1} ${bulge},${y2} ${x2},${y2}`, kind: t.kind });
    }
    // Beside the note when there's room, else just under it.
    const beside = from.right - c.left + 16 + 336 <= c.width;
    const card = beside
      ? { left: from.right - c.left + 16, top: Math.max(0, from.top - c.top - 12) }
      : { left: Math.max(0, Math.min(from.left - c.left, c.width - 336)), top: from.bottom - c.top + 10 };
    setFocus({ id: note.id, pinned, ties, linked, card: pinned && c.width < WIDE ? null : card });
  };

  // A tap outside closes a held preview. The finger that held the note may end with a tap of its own as it lets go (some
  // browsers send one, a phone after a long press usually doesn't): only that one, right as it lets go, is let pass.
  // (Letting "the next tap" pass instead ate the first real tap on the phone, so closing took two or three, 2026-10-20.)
  const dismiss = (e: React.MouseEvent) => {
    if (e.timeStamp - lifted.current < 400) return;
    press.current = null;
    setFocus(null);
  };

  /** A pill, its subtopics and notes; held, it folds or unfolds (the vibration says it took). */
  const branch = (b: Branch, bi: number, depth: number): React.ReactNode => {
    const id = b.topic?.id ?? b.kind;
    const shut = folds.isClosed(id);
    const kids = shut ? 0 : b.subtopics.length + b.notes.length;
    return (
      <section key={id} aria-label={b.name} className={cn("map-branch", depth > 0 && "map-sub", b.kind === "thread" && "map-thread")}
        style={{ "--b": bi, ...(depth ? {} : { "--branch": b.color ? `var(--series-${b.color})` : b.kind === "new" ? "var(--brand)" : "var(--muted-foreground)" }) } as React.CSSProperties}>
        <svg aria-hidden className="map-stems">{Array.from({ length: kids }, (_, i) => <path key={i} data-i={i} pathLength={1} style={{ "--i": i } as React.CSSProperties} />)}</svg>
        <button type="button" className="map-hub" aria-expanded={!shut}
          onPointerDown={(e) => {
            hubPress.current = { x: e.clientX, y: e.clientY, held: false };
            clearTimeout(timer.current);
            timer.current = window.setTimeout(() => {
              if (hubPress.current) hubPress.current.held = true;
              buzz(12);
              folds.toggle(id);
            }, HOLD_MS);
          }}
          onPointerMove={(e) => {
            const p = hubPress.current;
            if (p && !p.held && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) clearTimeout(timer.current);   // a scroll
          }}
          onPointerUp={() => { if (!hubPress.current?.held) clearTimeout(timer.current); }}
          onPointerCancel={() => { if (!hubPress.current?.held) clearTimeout(timer.current); }}
          onPointerLeave={() => { if (!hubPress.current?.held) clearTimeout(timer.current); }}
          onContextMenu={(e) => e.preventDefault()}
          onClick={() => {
            if (hubPress.current?.held) { hubPress.current = null; return; }        // the end of a hold, not a tap
            hubPress.current = null;
            ctx.go(b.topic ? { kind: "topic", id: b.topic.id } : { kind: b.kind === "new" ? "new" : "other" });
          }}>
          {b.kind === "thread" && <span aria-hidden className="mr-1 opacity-70">∿</span>}{b.name}
          {shut && <span className="map-count">{b.count}</span>}
        </button>
        {!shut && (
          <ul className="map-leaves">
            {b.subtopics.map((sub, i) => <li key={sub.topic!.id} className="map-sub-li" style={{ "--i": i } as React.CSSProperties}>{branch(sub, bi, depth + 1)}</li>)}
            {b.notes.map((n, k) => {
              const i = b.subtopics.length + k;
              return (
                <li key={n.id} style={{ "--i": i } as React.CSSProperties}>
                  <button type="button" data-id={n.id}
                    className={cn("map-leaf", focus?.id === n.id && "is-focus", focus?.linked.has(n.id) && "is-linked")}
                    onPointerEnter={(e) => {
                      if (e.pointerType !== "mouse" || focus?.pinned) return;
                      const leaf = e.currentTarget;
                      clearTimeout(timer.current);
                      timer.current = window.setTimeout(() => show(n, leaf, false), HOVER_MS);
                    }}
                    onPointerLeave={(e) => {
                      if (e.pointerType !== "mouse") return;
                      clearTimeout(timer.current);
                      if (!focus?.pinned) setFocus(null);
                    }}
                    onPointerDown={(e) => {
                      if (e.pointerType === "mouse") return;
                      const leaf = e.currentTarget;
                      press.current = { x: e.clientX, y: e.clientY, held: false };
                      clearTimeout(timer.current);
                      timer.current = window.setTimeout(() => {
                        if (press.current) press.current.held = true;
                        buzz(12);
                        show(n, leaf, true);
                      }, HOLD_MS);
                    }}
                    onPointerMove={(e) => {
                      const p = press.current;
                      if (p && !p.held && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) clearTimeout(timer.current);   // a scroll
                    }}
                    onPointerUp={(e) => { if (press.current?.held) lifted.current = e.timeStamp; else clearTimeout(timer.current); }}
                    onPointerCancel={(e) => { if (press.current?.held) lifted.current = e.timeStamp; else clearTimeout(timer.current); }}
                    onContextMenu={(e) => e.preventDefault()}
                    onClick={() => {
                      if (press.current?.held) { press.current = null; return; }      // the end of a hold, not a tap
                      press.current = null;
                      ctx.go({ kind: "note", id: n.id });
                    }}>
                    {titleOf(ctx.lib, n) || <span className="text-muted-foreground">Empty note</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    );
  };

  if (!branches.length) return <p className="px-5 pt-[12vh] text-center text-lg text-muted-foreground">Notes you add appear here.</p>;
  const focused = focus && ctx.lib.notes.find((n) => n.id === focus.id);
  return (
    <div ref={box} data-focus={focus ? "" : undefined} className={cn("note-map relative px-4 pt-2 pb-6", intro && "map-intro", className)}>
      {branches.map((b, bi) => branch(b, bi, 0))}
      <FirstVisitGuide id="map-fold" />
      {focus && focus.ties.length > 0 && (
        <svg aria-hidden className="map-strings">
          {focus.ties.map((t, i) => (
            <g key={i} className={`map-string map-string-${t.kind}`}>
              <path d={t.d} className="map-string-glow" />
              <path d={t.d} className="map-string-line" />
              <path d={t.d} pathLength={1} className="map-string-pulse" style={{ "--i": i } as React.CSSProperties} />
            </g>
          ))}
        </svg>
      )}
      {focused && focus.card && <Preview ctx={ctx} note={focused} className="map-card-float" style={focus.card} />}
      {focused && focus.pinned && !focus.card && (
        <>
          <div className="fixed inset-0 z-30" onClick={dismiss} onContextMenu={(e) => e.preventDefault()} />
          <Preview ctx={ctx} note={focused} className="map-card-sheet" onOpen={() => ctx.go({ kind: "note", id: focused.id })} />
        </>
      )}
      {focused && focus.pinned && focus.card && <div className="fixed inset-0 z-30" onClick={dismiss} onContextMenu={(e) => e.preventDefault()} />}
    </div>
  );
}
