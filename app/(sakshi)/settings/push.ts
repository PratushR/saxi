// Reminders on this device: the browser half of web push. The subscription goes to /api/push; the tick sends to it.
// On iPhone, push needs Saxi installed to the home screen first (iOS 16.4+); Android Chrome works in the browser too.
// Inside the iPhone app (mobile/) there is no web push: iOS hands the app a push token, /api/push stores Apple's
// address for it, and the address is kept here (APP_PUSH_KEY) while reminders are on.
import { z } from "zod";
import { sha256Hex } from "@/app/login/in-app";
import { APP_PUSH_KEY, appPushOff, browserPush, inApp, native, pushAddress } from "@/lib/native";
import { STORE_APPS } from "@/lib/stores";

const PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";

export type Support = "ok" | "unsupported" | "blocked";
export const UNSUPPORTED = `This browser can't show reminders. On an iPhone, ${STORE_APPS ? "the Saxi app can" : "add Saxi to the home screen first"}.`;
export const AGAIN = "That didn't go through. Try again in a moment.";
/** Where notifications are allowed again. An iPhone keeps it in its own Settings, for Saxi on the home screen too. */
export const blocked = () => (/iPhone|iPad/.test(navigator.userAgent)
  ? "Notifications are off for Saxi. Allow them in the iPhone's Settings, under Notifications."
  : "Notifications are blocked for Saxi. Allow them in the browser's site settings.");

export function pushSupport(): Support {
  if (inApp()) return "ok";                                   // iOS says whether they're allowed only when asked (turnOn)
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window) || !PUBLIC_KEY) return "unsupported";
  return Notification.permission === "denied" ? "blocked" : "ok";
}

/** The VAPID public key (base64url) as the bytes pushManager.subscribe wants. */
function keyBytes(base64url: string): ArrayBuffer {
  const raw = atob((base64url + "=".repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0)).buffer;
}

/** "Android · Chrome": how Settings tells his devices apart. */
function deviceName(): string {
  const ua = navigator.userAgent;
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iPhone" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "Device";
  const browser = /Edg\//.test(ua) ? "Edge" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return `${os} · ${browser}`;
}

/** How /api/settings names a device: the start of its address's SHA-256, as in app/api/settings/route.ts. */
export const deviceId = async (endpoint: string) => (await sha256Hex(endpoint)).slice(0, 16);

/**
 * Whether reminders are on on this device: it holds an address and the server still has it (`devices`, from
 * /api/settings). The server drops an address that died; the browser goes on holding it.
 */
export async function isOn(devices: { id: string }[]): Promise<boolean> {
  const endpoint = await pushAddress();
  if (!endpoint) return false;
  const id = await deviceId(endpoint);
  return devices.some((d) => d.id === id);
}

/** What "Send a test" says. The send drops an address that turns out dead, maybe this device's: then it's off here. */
export const testSays = (on: boolean, problem: string | null) =>
  !on ? "It didn't reach this device. Turn reminders on again." : problem ?? "Sent. It should show on this device in a moment.";

const ASK_MS = 20_000;                                        // with no connection iOS answers nothing at all, Chrome not for minutes

/** The iPhone app's turnOn: iOS asks the person (the first time), gives a token, and the server stores it. */
async function turnOnApp(): Promise<string | null> {
  let token: string;
  try {
    const late = new Promise<never>((_, no) => setTimeout(() => no(new Error("no answer")), ASK_MS));
    ({ token } = z.object({ token: z.string() }).parse(await Promise.race([native("SaxiPush", "register"), late])));
  } catch (e) {
    return (e as { code?: unknown } | null)?.code === "DENIED" ? blocked() : "This iPhone gave no answer. Check the connection, then turn this on again.";
  }
  const res = await fetch("/api/push", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, device: "iPhone · Saxi app" }) });
  const answer = z.object({ endpoint: z.string().optional(), error: z.string().optional() }).safeParse(await res.json().catch(() => ({}))).data ?? {};
  if (!res.ok || !answer.endpoint) return answer.error ?? AGAIN;
  try { localStorage.setItem(APP_PUSH_KEY, answer.endpoint); } catch { /* storage blocked: the toggle shows off, reminders still arrive */ }
  return null;
}

/** The browser's turnOn: asks for permission, then gives the server a new address. */
async function subscribe(): Promise<string | null> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission === "denied" ? blocked() : "Reminders stay off until notifications are allowed.";
  const reg = await navigator.serviceWorker.ready;
  // The address the browser still holds may be a dead one, and subscribing would hand it back: it goes first. When that
  // doesn't go through (no connection), it stops there, and the browser keeps what it has.
  await turnOff();
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(PUBLIC_KEY) });
  const res = await fetch("/api/push", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...sub.toJSON(), device: deviceName() }),
  });
  return res.ok ? null : ((await res.json().catch(() => ({}))).error ?? AGAIN);
}

let trying: Promise<string | null> | undefined;

/**
 * Asks for permission, subscribes and tells the server. `on` runs once reminders are on here; returns why they aren't, or
 * null. The answer comes within ASK_MS, and the try goes on: when it works after all, `on` still runs. Another tap joins
 * it: two at once would leave this device a second address, one the push service takes messages for and nobody sees.
 */
export async function turnOn(on: () => void): Promise<string | null> {
  const tell = (problem: string | null) => { if (!problem) on(); return problem; };
  if (inApp()) return tell(await turnOnApp());
  if (pushSupport() === "unsupported") return UNSUPPORTED;
  if (!navigator.onLine) return AGAIN;
  trying ??= subscribe().finally(() => { trying = undefined; });
  return Promise.race([trying.then(tell), new Promise<string>((done) => setTimeout(done, ASK_MS, AGAIN))]);
}

/** Reminders off here, on the server first: when that doesn't go through it throws, and this device keeps its address. */
export async function turnOff(): Promise<void> {
  const endpoint = await pushAddress();
  if (endpoint) {
    const res = await fetch("/api/push", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint }) }).catch(() => null);
    if (!res?.ok) throw new Error((await res?.json().catch(() => null))?.error ?? AGAIN);
  }
  if (inApp()) return appPushOff();
  await (await browserPush())?.unsubscribe();
}

export type Nudge = { kind: string; day: string; sent: number };
type Times = { morning_brief_at: string | null; debrief_nudge_at: string | null; weekly_review_at: string | null };

/**
 * Reminders that stopped without a word: no device is left and the newest one reached nobody (switched off by hand, the
 * newest had reached a device; a sign-out from the last one marks it as lost, /api/push). Returns that one, or null when
 * there is nothing to say: every time is off, none ever went out, or a read gave no answer. Pure: Witness's page asks it.
 */
export function lostReminder(devices: number | null, newest: Nudge | null, times: Times | null): Nudge | null {
  const wanted = times?.morning_brief_at || times?.debrief_nudge_at || times?.weekly_review_at;
  return devices === 0 && newest?.sent === 0 && wanted ? newest : null;
}

const AWAY_KEY = "saxi.push.away";
const nameOf = (n: Nudge) => `${n.day} ${n.kind}`;             // two can go out in one day

/** This device has dealt with that reminder (put away, turned on again, or switched off by hand): Witness won't ask. */
export function putAway(n: Nudge | undefined) {
  try { if (n) localStorage.setItem(AWAY_KEY, nameOf(n)); } catch { /* storage blocked: it asks again next time */ }
}
export function isAway(n: Nudge): boolean {
  try { return localStorage.getItem(AWAY_KEY) === nameOf(n); } catch { return false; }
}
