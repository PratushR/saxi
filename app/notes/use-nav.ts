"use client";

import { useCallback, useSyncExternalStore } from "react";
import { parsePlace, placeUrl, type Place } from "@/lib/notes/place";

// Native pushState (Next.js keeps its router in step with it), so moving between Notes screens never asks the
// server for anything: it works the same offline.
const EVENT = "notes-nav";
function subscribe(cb: () => void) {
  addEventListener("popstate", cb);
  addEventListener(EVENT, cb);
  return () => {
    removeEventListener("popstate", cb);
    removeEventListener(EVENT, cb);
  };
}
const read = () => location.search;

/**
 * Notes Home, from outside the Notes screens: the bottom bar's Hive, tapped while a note is open. A link to /notes
 * changes the address through Next.js, which this hook never hears, so the note stayed (2026-10-31).
 */
export function goNotesHome() {
  history.pushState({ notes: true }, "", placeUrl({ kind: "home" }));
  dispatchEvent(new Event(EVENT));
}

/** The current Notes screen, `go` to another (Back returns), and `back`. */
export function useNav() {
  const search = useSyncExternalStore(subscribe, read, () => "");
  const go = useCallback((place: Place, replace = false) => {
    const url = placeUrl(place);
    if (replace) history.replaceState({ ...history.state, notes: true }, "", url);
    else history.pushState({ notes: true }, "", url);
    dispatchEvent(new Event(EVENT));
  }, []);
  // A screen opened from inside Notes goes back to where you were; one opened directly goes to Home.
  const back = useCallback(() => (history.state?.notes ? history.back() : go({ kind: "home" }, true)), [go]);
  return { place: parsePlace(search), go, back };
}
