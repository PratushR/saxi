// The iPhone app (mobile/) is a web view on this site. It adds "SaxiApp/<version>" to the browser's name, and its
// native pieces (mobile/ios/App/App/CapacitorView.swift) answer through Capacitor's bridge, which the app puts on
// every page as window.Capacitor. Nothing here loads Capacitor's own JavaScript.
type Bridge = { nativePromise?: (plugin: string, method: string, options: object) => Promise<unknown> };

export const inApp = () => typeof navigator !== "undefined" && /\bSaxiApp\//.test(navigator.userAgent);
/**
 * The app has its own recorder: builds from 6 on add "SaxiMic/1" to the browser's name. Asked this way because a call
 * to a native piece an older build doesn't have is never answered, and the page would wait for good.
 */
export const hasAppMic = () => typeof navigator !== "undefined" && /\bSaxiMic\//.test(navigator.userAgent);
/** The app can sell a plan (Apple's in-app purchase): builds that add "SaxiStore/1". Asked this way for the same reason. */
export const hasAppStore = () => typeof navigator !== "undefined" && /\bSaxiStore\//.test(navigator.userAgent);

// The Android app from Google Play (android/) is this site shown full screen by the phone's browser. On the way in the
// browser names the app as the page's referrer, and the app's own start address carries "?play" for browsers that
// don't. The tab remembers it (sessionStorage is one tab's own, so the browser itself and the installed web app never
// see it). Inside it Saxi sells nothing, which is Google's rule for an app without Play billing: Settings → Plan.
export const ANDROID_APP = "me.saxi.app";
export const fromPlayApp = (referrer: string, search: string) =>
  referrer === `android-app://${ANDROID_APP}` || referrer.startsWith(`android-app://${ANDROID_APP}/`) || new URLSearchParams(search).has("play");

export function inPlayApp(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (fromPlayApp(document.referrer, location.search)) sessionStorage.setItem("play", "1");
    return sessionStorage.getItem("play") === "1";
  } catch {
    return false;
  }
}

/** Asks the app's native side; the answer is unchecked, so parse it with Zod. */
export function native(plugin: string, method: string, options: object = {}): Promise<unknown> {
  const call = (window as unknown as { Capacitor?: Bridge }).Capacitor?.nativePromise;
  return call ? call(plugin, method, options) : Promise.reject(new Error("This needs the Saxi app."));
}

/**
 * A small tap under the finger: the phone's vibration where the browser has one (Android), a haptic inside the iPhone
 * app (an iPhone's browser has none). Never waited on: a build without the native piece simply doesn't answer.
 */
export function buzz(ms: number) {
  if (typeof navigator === "undefined") return;
  if (inApp()) void native("SaxiHaptics", "tap", { strong: ms > 50 }).catch(() => {});
  else navigator.vibrate?.(ms);
}

/** Where the app keeps this iPhone's reminders address (its row in push_subscriptions) while reminders are on. */
export const APP_PUSH_KEY = "saxi.push";

/** What the browser holds for web push, if anything. */
export const browserPush = async () => (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription();

/** The address reminders reach this device at (its row in push_subscriptions), or null when it holds none. */
export async function pushAddress(): Promise<string | null> {
  try { return inApp() ? localStorage.getItem(APP_PUSH_KEY) : (await browserPush())?.endpoint ?? null; } catch { return null; }
}

/** Reminders off on this iPhone: iOS shows none of Saxi's until they are turned on again. Its row is the caller's to delete. Never throws. */
export async function appPushOff() {
  try { localStorage.removeItem(APP_PUSH_KEY); } catch { /* storage blocked */ }
  // Not waited on for long: build 2 has no SaxiPush, and a call to a missing native piece is never answered.
  await Promise.race([native("SaxiPush", "unregister").catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
}

/** The person closed a native sheet: nothing to tell them. */
export const cancelled = (e: unknown) => (e as { code?: unknown } | null)?.code === "CANCELLED";
