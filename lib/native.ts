// The iPhone app (mobile/) is a web view on this site. It adds "SaxiApp/<version>" to the browser's name, and its
// native pieces (mobile/ios/App/App/CapacitorView.swift) answer through Capacitor's bridge, which the app puts on
// every page as window.Capacitor. Nothing here loads Capacitor's own JavaScript.
type Bridge = { nativePromise?: (plugin: string, method: string, options: object) => Promise<unknown> };

export const inApp = () => typeof navigator !== "undefined" && /\bSaxiApp\//.test(navigator.userAgent);

/** Asks the app's native side; the answer is unchecked, so parse it with Zod. */
export function native(plugin: string, method: string, options: object = {}): Promise<unknown> {
  const call = (window as unknown as { Capacitor?: Bridge }).Capacitor?.nativePromise;
  return call ? call(plugin, method, options) : Promise.reject(new Error("This needs the Saxi app."));
}

/** The person closed a native sheet: nothing to tell them. */
export const cancelled = (e: unknown) => (e as { code?: unknown } | null)?.code === "CANCELLED";
