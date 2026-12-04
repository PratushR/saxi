"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/sheet";
import { guide, shouldShowGuide, type GuideId } from "@/lib/guides";
import { localDay } from "@/lib/time";
import { cn } from "@/lib/utils";

/**
 * A guide clip (lib/guides.ts): silent, looping, in the phone's theme. Under reduced motion it waits with its controls
 * instead of playing by itself. Never taller than about half the screen, so the words under it stay in view.
 */
export function GuideVideo({ id, className }: { id: GuideId; className?: string }) {
  const g = guide(id);
  const ref = useRef<HTMLVideoElement>(null);
  // Only ever drawn in the browser (a sheet, the welcome step's last screen), so matchMedia is there.
  const [still] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const v = ref.current;
    if (!v || still) return;
    v.muted = true;                                               // set before play(), or autoplay rules refuse it
    v.play().catch(() => {});
  }, [id, still]);
  return (
    <video ref={ref} key={id} muted loop playsInline preload="auto" controls={still} aria-label={g.title}
      className={cn("mx-auto block w-full rounded-2xl border bg-muted", g.wide ? "aspect-[8/5]" : "aspect-[4/5]", className)}
      style={{ maxWidth: g.wide ? undefined : "calc(56dvh * 0.8)" }}>
      <source src={`/guides/${id}-dark.mp4`} type="video/mp4" media="(prefers-color-scheme: dark)" />
      <source src={`/guides/${id}-light.mp4`} type="video/mp4" />
    </video>
  );
}

/** A guide in a sheet: the clip, its line, Got it. */
export function GuideSheet({ id, onClose }: { id: GuideId; onClose: () => void }) {
  const g = guide(id);
  return (
    <Sheet label={g.title} onClose={onClose}>
      <div className="flex flex-col gap-3 px-2 pb-1">
        <GuideVideo id={id} />
        <div className="px-1">
          <h2 className="text-base font-semibold tracking-tight">{g.title}</h2>
          <p className="mt-0.5 text-[15px] text-muted-foreground">{g.line}</p>
        </div>
        <Button className="h-12 text-base" onClick={onClose}>Got it</Button>
      </div>
    </Sheet>
  );
}

const SEEN = (id: GuideId) => `saxi:guide:${id}`;
const DAY = "saxi:guide-day";

/**
 * The first time someone opens a screen, its guide, once. No more than one guide a day, so a new person meets one
 * feature at a time; the rest wait for a later visit. Offline it waits too (the clip wouldn't load).
 */
export function FirstVisitGuide({ id }: { id: GuideId }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const due = () => {
      try { return navigator.onLine && shouldShowGuide(localStorage.getItem(SEEN(id)) !== null, localStorage.getItem(DAY), localDay()); }
      catch { return false; }                                     // storage blocked: never nag
    };
    if (!due()) return;
    const t = setTimeout(() => {
      if (!due()) return;                                         // another screen's guide got there first
      try { localStorage.setItem(SEEN(id), "1"); localStorage.setItem(DAY, localDay()); } catch { return; }
      setOpen(true);
    }, 700);                                                      // after the screen has drawn: it opens at once, as always
    return () => clearTimeout(t);
  }, [id]);
  return open ? <GuideSheet id={id} onClose={() => setOpen(false)} /> : null;
}
