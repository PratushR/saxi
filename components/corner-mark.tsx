"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useLinkStatus } from "next/link";
import { Mark } from "@/components/mark/mark";

// What's loading right now: tab links whose navigation is pending (NavPending) and screens still fetching their
// data (useLoading). The corner mark shows only when it lasts longer than 0.3 s, so fast screens stay instant.
let loading = 0;
const listeners = new Set<() => void>();
const change = (d: number) => {
  loading = Math.max(0, loading + d);
  listeners.forEach((f) => f());
};
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
};

/** A screen or a link counts as loading while `on` is true. */
export function useLoading(on: boolean) {
  useEffect(() => {
    if (!on) return;
    change(1);
    return () => change(-1);
  }, [on]);
}

/** Put inside a <Link>: it counts as loading while its navigation is pending. */
export function NavPending() {
  useLoading(useLinkStatus().pending);
  return null;
}

/** At the right end of a mode's tabs: the small mark turns while a screen takes longer than 0.3 s, then settles and fades. */
export function CornerMark() {
  const busy = useSyncExternalStore(subscribe, () => loading > 0, () => false);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!busy) return;
    const t = setTimeout(() => setShown(true), 300);
    return () => clearTimeout(t);
  }, [busy]);
  return (
    <span aria-hidden className={`ml-auto self-center text-muted-foreground transition-opacity duration-300 ${shown ? "opacity-100" : "opacity-0"}`}>
      <Mark kind="line" size={20} busy={shown && busy} onSettled={() => setShown(false)} />
    </span>
  );
}
