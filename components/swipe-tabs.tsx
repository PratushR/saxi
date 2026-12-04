"use client";

import { usePathname, useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { cn, swipeCommits, tabOf } from "@/lib/utils";

/**
 * Whether a touch starting at `target` belongs to something else: a sheet, a text field, something that scrolls
 * sideways, or an element with its own drag (touch-action: none, like the Tasks grips).
 */
function ownedElsewhere(target: EventTarget | null, root: HTMLElement) {
  for (let el = target instanceof Element ? target : null; el && el !== root; el = el.parentElement) {
    if (el.matches("dialog, input, textarea, select, [contenteditable='true']")) return true;
    const s = getComputedStyle(el);
    if (s.touchAction === "none") return true;
    if ((s.overflowX === "auto" || s.overflowX === "scroll") && el.scrollWidth > el.clientWidth + 1) return true;
  }
  return false;
}

/**
 * Swipe between a mode's tabs (Quest: Timer · Tasks · Reports). The screen follows the finger; a swipe past 30% of
 * the width or a quick flick slides it away and the next tab slides in from that side; at either end it resists and
 * springs back. Tapping a tab slides the same way. Vertical scrolling stays the browser's (touch-action: pan-y), and
 * the laptop keeps clicking the tabs (touch and pen only). The page moves by a transform, which the phone's GPU does
 * alone: moving it by `left` laid the whole page out again on every frame of every slide and drag (most of the time
 * Tasks took to open, 2026-10-20). A screen's fixed bars and notices go through `ToBody`, so they don't ride along.
 */
export function SwipeTabs({ hrefs, children }: { hrefs: string[]; children: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const at = hrefs.indexOf(tabOf(path, hrefs) ?? "");
  const touch = useRef<{ id: number; x: number; y: number; t: number; sideways: boolean | null } | null>(null);
  const swiped = useRef(false);                               // swallows the click a swipe can end with
  const [dx, setDx] = useState(0);
  const [phase, setPhase] = useState<"rest" | "drag" | "back" | "out">("rest");
  const [enter, setEnter] = useState(0);                      // the arriving tab slides in from the right (1) or the left (-1)
  const [seen, setSeen] = useState(path);
  if (path !== seen) {                                        // a new tab arrived (swipe or tap): it slides in
    const was = hrefs.indexOf(tabOf(seen, hrefs) ?? "");
    setSeen(path);
    setEnter(was >= 0 && at >= 0 && was !== at ? Math.sign(at - was) : 0);
    setDx(0);
    setPhase("rest");
  }

  const end = (e: React.PointerEvent<HTMLDivElement>) => {
    const t = touch.current;
    touch.current = null;
    if (!t?.sideways) return;
    swiped.current = true;
    const moved = e.clientX - t.x;
    const next = at + (moved < 0 ? 1 : -1);
    if (next >= 0 && next < hrefs.length && swipeCommits(moved, e.timeStamp - t.t, e.currentTarget.offsetWidth)) {
      setPhase("out");
      setDx(Math.sign(moved) * e.currentTarget.offsetWidth * 0.4);
      router.push(hrefs[next]);
    } else {
      setPhase("back");
      setDx(0);
    }
  };

  return (
    <div className="flex flex-1 flex-col overflow-x-clip">
      <div
        onPointerDown={(e) => {
          swiped.current = false;
          if (!e.isPrimary) {                                  // a second finger: a pinch (the Timeline's zoom), not a swipe
            if (touch.current?.sideways) { setPhase("back"); setDx(0); }
            touch.current = null;
            return;
          }
          if (e.pointerType === "mouse" || at < 0 || ownedElsewhere(e.target, e.currentTarget)) return;
          touch.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, sideways: null };
        }}
        onPointerMove={(e) => {
          const t = touch.current;
          if (!t || t.id !== e.pointerId) return;
          const [mx, my] = [e.clientX - t.x, e.clientY - t.y];
          if (t.sideways === null) {
            if (Math.abs(mx) < 10 && Math.abs(my) < 10) return;
            t.sideways = Math.abs(mx) > Math.abs(my) * 1.2;    // mostly up or down: a scroll, the browser's
            if (!t.sideways) { touch.current = null; return; }
            try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the pointer already ended */ }
            setPhase("drag");
          }
          const blocked = (mx < 0 && at === hrefs.length - 1) || (mx > 0 && at === 0);
          setDx(blocked ? mx * 0.25 : mx);                     // no tab that way: it resists
        }}
        onPointerUp={end}
        onPointerCancel={() => {
          if (touch.current?.sideways) { setPhase("back"); setDx(0); }
          touch.current = null;
        }}
        onClickCapture={(e) => {
          if (!swiped.current) return;
          swiped.current = false;
          e.preventDefault();
          e.stopPropagation();
        }}
        onAnimationEnd={(e) => e.target === e.currentTarget && setEnter(0)}
        style={{
          transform: dx ? `translateX(${dx}px)` : undefined,
          opacity: phase === "out" ? 0 : 1,
          transition: phase === "drag" || phase === "rest" ? "none" : phase === "out" ? "transform 160ms ease-in, opacity 160ms ease-in" : "transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1)",
        }}
        className={cn("relative flex flex-1 flex-col touch-pan-y touch-pinch-zoom", enter === 1 && "swipe-in-right", enter === -1 && "swipe-in-left")}
      >
        {children}
      </div>
    </div>
  );
}
