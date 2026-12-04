"use client";

import { useEffect, useRef, useState } from "react";
import { yantraParts, yantraPetals } from "@/components/mark/geometry";

const svg = (inner: string) => ({ __html: `<svg class="mk" viewBox="0 0 200 200" width="196" height="196">${inner}</svg>` });
const PARTS = yantraParts();
const PETALS = svg(yantraPetals());
const RING = svg(PARTS.ring);
const EYE = svg(PARTS.eye);
const TRIANGLES = svg(PARTS.triangles);

const INTRO_MS = 3200;          // the whole opening, then ~1 s with all of it still, before the fade (Pratush: "about 3 seconds")
const QUICK_MS = 350;           // "Talk to Saxi" (/capture?go=1): the mic is already recording, so get out of the way

/**
 * Opening the app: the Sri Yantra's triangles stand still (Pratush: moving, they pulled attention from "Witness the
 * self"); a point of light at the centre, the circle and petals fade in, the eye of the witness opens, then SAXI and
 * "Witness the self." The moving pieces are HTML layers moved only by transform and opacity, so the compositor plays
 * them smoothly while the app's scripts load. It leaves after the intro or once the page has loaded, whichever is
 * later. If the scripts never run (offline with a stale cache), CSS fades it out after 5 s on its own (.boot-splash).
 */
export function BootSplash() {
  const [gone, setGone] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const timers: number[] = [];
    // The address the app was opened with: the recorder may already have removed ?go=1 from location.
    const opened = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.name ?? location.href;
    const quick = new URL(opened, location.href).searchParams.get("go") === "1";
    // The intro's clock started when the splash was first styled (its own fallback animation began then), which
    // can be well after navigation start; first-contentful-paint isn't it either (the opening starts in the dark).
    const started = Number(el.getAnimations()[0]?.startTime ?? performance.now());
    const finish = () => {
      el.dataset.out = "";
      timers.push(window.setTimeout(() => setGone(true), 650));
    };
    const ready = () => timers.push(window.setTimeout(finish, Math.max(quick ? QUICK_MS : 200, (quick ? 0 : started + INTRO_MS) - performance.now())));
    if (document.readyState === "complete") ready();
    else window.addEventListener("load", ready, { once: true });
    return () => {
      window.removeEventListener("load", ready);
      timers.forEach((t) => clearTimeout(t));
    };
  }, []);

  if (gone) return null;
  return (
    <div ref={ref} aria-hidden className="boot-splash">
      <div className="boot-stage">
        <div className="boot-mark">
          <span className="boot-bindu" />
          <div className="boot-petals" dangerouslySetInnerHTML={PETALS} />
          <div className="boot-ring" dangerouslySetInnerHTML={RING} />
          <div dangerouslySetInnerHTML={TRIANGLES} />
          <div className="boot-eye" dangerouslySetInnerHTML={EYE} />
        </div>
        <p className="boot-title">
          {[..."SAXI"].map((c, i) => <span key={i} style={{ "--k": i - 1.5 } as React.CSSProperties}>{c}</span>)}
        </p>
        <p className="boot-tag">Witness the self.</p>
      </div>
    </div>
  );
}
