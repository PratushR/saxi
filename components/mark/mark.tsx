"use client";

import { useEffect, useId, useRef, type RefObject } from "react";
import { cn } from "@/lib/utils";
import { markInner, type MarkKind } from "./geometry";
import { rest, settleFrom, settleStep, swing, type Settle } from "./motion";

type Props = {
  /** "star" (in the app, still), "line" (small places), "yantra" (opening), "sakshi" (the app icon, with its circles). */
  kind?: MarkKind;
  size: number;
  /** Turns while true; settles back into the star when it turns false. */
  busy?: boolean;
  /** Called after the settle that follows busy turning false. */
  onSettled?: () => void;
  className?: string;
  label?: string;
};

/** Sakshi's mark. Small marks turn while something works and click back into the star when it's done; the eye never moves. */
export function Mark({ kind = "star", size, busy = false, onSettled, className, label }: Props) {
  const id = `mk${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const ref = useRef<SVGSVGElement>(null);
  useMarkMotion(ref, busy, size <= 40 ? 9 : 20, onSettled);
  return (
    <svg
      ref={ref}
      viewBox="0 0 200 200"
      width={size}
      height={size}
      className={cn("mk", className)}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      dangerouslySetInnerHTML={{ __html: markInner(kind, id, size) }}
    />
  );
}

/**
 * Turns the mark's triangles by setting their transforms straight on the SVG, once a frame, only while it moves.
 * `amp` is the swing: small marks swing less, so they never read as one triangle.
 */
function useMarkMotion(ref: RefObject<SVGSVGElement | null>, busy: boolean, amp: number, onSettled: (() => void) | undefined) {
  const latest = useRef(onSettled);
  useEffect(() => {
    latest.current = onSettled;
  });
  const state = useRef(rest());
  const moved = useRef(false);                           // turned since it last came to rest
  const dir = useRef<[number, number]>([1, 1]);          // which way each triangle was going, for the settle

  useEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    const m = state.current;
    const ups = [...svg.querySelectorAll(".up")], dns = [...svg.querySelectorAll(".dn")];
    const weave = ups[0]?.getAttribute("mask");          // drawn at rest; it only fits the crossings there
    const paint = (still: boolean) => {
      ups.forEach((g) => {
        g.setAttribute("transform", `rotate(${m.a.toFixed(2)} 100 100)`);
        if (weave && still) g.setAttribute("mask", weave);
        else g.removeAttribute("mask");
      });
      dns.forEach((g) => g.setAttribute("transform", `rotate(${m.b.toFixed(2)} 100 100)`));
    };
    const done = () => {
      moved.current = false;
      latest.current?.();
    };

    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      // Nothing turns; a wait that ends still counts as settled.
      if (busy) moved.current = true;
      else if (moved.current) done();
      return;
    }
    if (!busy && !moved.current) return;                 // at rest and staying there

    let raf = 0, last = performance.now(), t0 = 0;
    let settle: Settle | null = null;
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (busy) {
        const pa = m.a, pb = m.b;
        swing(m, dt, amp);
        if (m.a !== pa) dir.current = [m.a - pa, m.b - pb];
        moved.current = true;
        paint(false);
      } else {
        if (!settle) {
          settle = settleFrom(m, dir.current[0], dir.current[1]);
          t0 = now;
        }
        const landed = settleStep(m, settle, now - t0);
        paint(landed);
        if (landed) return done();
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [busy, amp, ref]);
}
