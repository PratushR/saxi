"use client";

import { useSyncExternalStore } from "react";

// How much of the screen the on-screen keyboard covers (0 when it's closed). Android Chrome and iOS lay the
// keyboard over the page without resizing it, so anything pinned to the bottom moves up by this much.
const keyboardInset = () => {
  const v = window.visualViewport;
  return v ? Math.max(0, Math.round(innerHeight - v.height - v.offsetTop)) : 0;
};
const onViewport = (cb: () => void) => {
  const v = window.visualViewport;
  v?.addEventListener("resize", cb);
  v?.addEventListener("scroll", cb);
  return () => {
    v?.removeEventListener("resize", cb);
    v?.removeEventListener("scroll", cb);
  };
};

export const ABOVE_NAV = "calc(61px + env(safe-area-inset-bottom))";         // the bottom bar's height

/** The keyboard's height in px, live. Pin a bar at `bottom: keyboard ? `${keyboard}px` : ABOVE_NAV`. */
export const useKeyboardInset = () => useSyncExternalStore(onViewport, keyboardInset, () => 0);
