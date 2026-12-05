"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { buzz } from "@/lib/native";

let arriving: "in" | "out" | null = null;                    // how the next Timeline page comes in

const HREF = "[data-zoom]";

/**
 * Pinch on the phone, Ctrl + scroll on the laptop, between the Timeline's levels: fingers apart (Ctrl + scroll up) goes
 * in, to the day, week, month or year under them (`data-zoom` on its node or card), else to `into`; together (Ctrl +
 * scroll down) goes out, to `out`. The page follows the fingers and goes past a quarter, else springs back; the page
 * that arrives grows into place going in, settles from larger going out (animus.css). The page keys this by its
 * period, so each arrival is a fresh one.
 */
export function Zoom({ out, into, children }: { out: string | null; into: string | null; children: React.ReactNode }) {
  const router = useRouter();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current!;
    if (arriving) el.classList.add(arriving === "in" ? "an-enter-in" : "an-enter-out");
    arriving = null;
    if (out) router.prefetch(out);
    if (into) router.prefetch(into);

    let gone = false;
    const go = (dir: "in" | "out", at: { x: number; y: number } | null) => {
      const href = dir === "out" ? out : document.elementFromPoint(at!.x, at!.y)?.closest<HTMLElement>(HREF)?.dataset.zoom ?? into;
      if (!href || gone) return false;
      gone = true;
      arriving = dir;
      buzz(8);
      el.style.transition = "transform 0.2s ease-in, opacity 0.2s ease-in";
      el.style.transform = `scale(${dir === "out" ? 0.86 : 1.14})`;
      el.style.opacity = "0.35";
      router.push(href);
      return true;
    };
    const settle = () => {
      el.style.transition = "transform 0.25s cubic-bezier(0.2, 0.8, 0.2, 1)";
      el.style.transform = "";
    };

    let start = 0, scale = 1, mid = { x: 0, y: 0 };
    const gap = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const down = (e: TouchEvent) => {
      if (e.touches.length !== 2 || gone) return;
      const r = el.getBoundingClientRect();
      start = gap(e.touches);
      mid = { x: (e.touches[0].clientX + e.touches[1].clientX) / 2, y: (e.touches[0].clientY + e.touches[1].clientY) / 2 };
      el.style.transition = "none";
      el.style.transformOrigin = `${mid.x - r.left}px ${mid.y - r.top}px`;
    };
    const move = (e: TouchEvent) => {
      if (!start || e.touches.length !== 2) return;
      scale = Math.min(1.6, Math.max(0.6, gap(e.touches) / start));
      el.style.transform = `scale(${scale})`;
    };
    const up = (e: TouchEvent) => {
      if (!start || e.touches.length > 1) return;
      const s = scale;
      start = 0;
      scale = 1;
      if (s < 0.8 && go("out", null)) return;
      if (s > 1.25 && go("in", mid)) return;
      settle();
    };

    let wheel = 0, rest = 0;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();                                     // the browser's own zoom
      wheel += e.deltaY;
      clearTimeout(rest);
      rest = window.setTimeout(() => (wheel = 0), 250);
      if (wheel > 60) go("out", null);
      else if (wheel < -60) go("in", { x: e.clientX, y: e.clientY });
    };

    el.addEventListener("touchstart", down, { passive: true });
    el.addEventListener("touchmove", move, { passive: true });
    el.addEventListener("touchend", up);
    el.addEventListener("touchcancel", up);
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("touchstart", down);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", up);
      el.removeEventListener("touchcancel", up);
      window.removeEventListener("wheel", onWheel);
      clearTimeout(rest);
    };
  }, [out, into, router]);

  return <div ref={ref} className="flex flex-1 flex-col touch-pan-x touch-pan-y">{children}</div>;
}
