// Reminders on this phone: the browser half of web push. The subscription goes to /api/push; the tick sends to it.
// On iPhone, push needs Saxi installed to the home screen first (iOS 16.4+); Android Chrome works in the browser too.
// Inside the iPhone app (mobile/) there is no web push: iOS hands the app a push token, /api/push stores Apple's
// address for it, and the address is kept here (APP_PUSH_KEY) while reminders are on.
import { z } from "zod";
import { APP_PUSH_KEY, appPushOff, inApp, native } from "@/lib/native";

const PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";

export type Support = "ok" | "unsupported" | "blocked";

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

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() === "unsupported") return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

/** Whether reminders are on on this device. */
export async function isOn(): Promise<boolean> {
  if (inApp()) { try { return Boolean(localStorage.getItem(APP_PUSH_KEY)); } catch { return false; } }
  return Boolean(await currentSubscription());
}

const ASK_MS = 20_000;                                        // with no connection iOS answers nothing at all

/** The iPhone app's turnOn: iOS asks the person (the first time), gives a token, and the server stores it. */
async function turnOnApp(): Promise<string | null> {
  let token: string;
  try {
    const late = new Promise<never>((_, no) => setTimeout(() => no(new Error("no answer")), ASK_MS));
    ({ token } = z.object({ token: z.string() }).parse(await Promise.race([native("SaxiPush", "register"), late])));
  } catch (e) {
    return (e as { code?: unknown } | null)?.code === "DENIED"
      ? "Notifications are off for Saxi. Allow them in the iPhone's Settings, under Notifications, then turn this on again."
      : "This iPhone gave no answer. Check the connection, then turn this on again.";
  }
  const res = await fetch("/api/push", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, device: "iPhone · Saxi app" }) });
  const answer = z.object({ endpoint: z.string().optional(), error: z.string().optional() }).safeParse(await res.json().catch(() => ({}))).data ?? {};
  if (!res.ok || !answer.endpoint) return answer.error ?? "That didn't go through. Try again in a moment.";
  try { localStorage.setItem(APP_PUSH_KEY, answer.endpoint); } catch { /* storage blocked: the toggle shows off, reminders still arrive */ }
  return null;
}

/** Asks for permission, subscribes and tells the server. Returns why it didn't work, or null. */
export async function turnOn(): Promise<string | null> {
  if (inApp()) return turnOnApp();
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    return permission === "denied"
      ? "Notifications are blocked for Saxi. Allow them in the browser's site settings, then turn this on again."
      : "Reminders stay off until notifications are allowed.";
  }
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(PUBLIC_KEY) }));
  const res = await fetch("/api/push", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...sub.toJSON(), device: deviceName() }),
  });
  return res.ok ? null : ((await res.json().catch(() => ({}))).error ?? "That didn't go through. Try again in a moment.");
}

export async function turnOff(): Promise<void> {
  if (inApp()) return appPushOff();
  const sub = await currentSubscription();
  if (!sub) return;
  await fetch("/api/push", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) });
  await sub.unsubscribe();
}
