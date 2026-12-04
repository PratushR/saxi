"use client";

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

const never = () => () => {};

/**
 * Renders its children straight on <body>. A screen's fixed bar or notice goes through it, so it stays fixed to the
 * screen while the page under it slides (components/swipe-tabs.tsx moves pages with a transform, and a fixed element
 * inside a transformed one would ride along with it). Client-only: nothing on the server's first render.
 */
export function ToBody({ children }: { children: React.ReactNode }) {
  const client = useSyncExternalStore(never, () => true, () => false);
  return client ? createPortal(children, document.body) : null;
}
