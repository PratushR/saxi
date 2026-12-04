import { useSyncExternalStore } from "react";

// Which Home the phone shows, the outline (Upgrades C1), the map or the recent list: kept on this device (a per-device
// convenience, so localStorage). A new key, so the outline replaced the map once for everyone. Its own small module,
// so the bottom bar's double tap on Hive can switch it without loading the map.
export type HomeView = "outline" | "map" | "list";
const KEY = "saxi:notes-home-v2";
let fallback: HomeView = "outline";                        // when storage is blocked, the choice lasts until the page closes
const listeners = new Set<() => void>();
const read = (): HomeView => {
  try {
    const v = localStorage.getItem(KEY);
    return v === "list" || v === "map" || v === "outline" ? v : fallback;
  } catch { return fallback; }
};

/** The laptop layout (Tailwind's lg): Home is a sidebar there, with the map beside it. */
export const LAPTOP = "(min-width: 64rem)";

export function setHomeView(next: HomeView) {
  fallback = next;
  try { localStorage.setItem(KEY, next); } catch { /* private window: kept in memory */ }
  listeners.forEach((l) => l());
}

export function useHomeView() {
  const view = useSyncExternalStore((cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; }, read, () => "outline" as const);
  return [view, setHomeView] as const;
}
