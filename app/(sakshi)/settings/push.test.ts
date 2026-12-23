import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => { process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = "BAAA"; });   // read when push.ts loads

import { AGAIN, deviceId, isAway, isOn, lostReminder, putAway, testSays, turnOff, turnOn, UNSUPPORTED } from "./push";

const OLD = "https://fcm.googleapis.com/fcm/send/old";
const FRESH = "https://fcm.googleapis.com/fcm/send/fresh";

/** The browser and /api/push, played by this test: the address the browser holds, and what happened, in order. */
function device({ holds = null, says = "granted", offline = false, status = 200, app = false, ua = app ? "iPhone SaxiApp/1" : "Chrome/1", takes = 0, worker = true }: {
  holds?: string | null; says?: string; offline?: boolean; status?: number; app?: boolean; ua?: string; takes?: number; worker?: boolean;
} = {}) {
  const d = { holds, log: [] as string[], stored: new Map<string, string>() };
  const subscription = (endpoint: string) => ({
    endpoint, toJSON: () => ({ endpoint }),
    unsubscribe: async () => { d.log.push("browser lets go"); d.holds = null; },
  });
  const pushManager = {
    getSubscription: async () => d.holds && subscription(d.holds),
    subscribe: async () => {
      d.log.push("subscribe");
      if (takes) await new Promise((r) => setTimeout(r, takes));
      return subscription(d.holds ??= FRESH);                                 // a browser hands back what it still holds
    },
  };
  const Notification = { permission: "default", requestPermission: async () => { d.log.push("ask"); return says; } };
  const reg = worker ? { pushManager } : undefined;
  vi.stubGlobal("navigator", { userAgent: ua, onLine: true, serviceWorker: { ready: reg ? Promise.resolve(reg) : new Promise(() => {}), getRegistration: async () => reg } });
  const nativePromise = async (_plugin: string, method: string) => {
    d.log.push(method);
    if (method === "register" && says === "denied") throw Object.assign(new Error("off"), { code: "DENIED" });
  };
  vi.stubGlobal("window", { PushManager: {}, Notification, Capacitor: { nativePromise } });
  vi.stubGlobal("Notification", Notification);
  vi.stubGlobal("localStorage", { getItem: (k: string) => d.stored.get(k) ?? null, setItem: (k: string, v: string) => d.stored.set(k, v), removeItem: (k: string) => d.stored.delete(k) });
  vi.stubGlobal("fetch", async (_url: string, init: { method: string; body: string }) => {
    if (offline) throw new TypeError("Failed to fetch");
    d.log.push(`${init.method} ${JSON.parse(init.body).endpoint}`);
    return Response.json(status === 200 ? { ok: true } : { error: "Sign in first" }, { status });
  });
  return d;
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const nothing = () => {};

describe("reminders that stopped without a word", () => {
  const on = { morning_brief_at: null, debrief_nudge_at: null, weekly_review_at: "18:00:00" };
  const off = { ...on, weekly_review_at: null };
  const newest = (sent: number) => ({ kind: "morning", day: "2026-12-10", sent });

  it.each([
    ["no device left, and the newest reached nobody", 0, newest(0), on, true],
    ["switched off by hand: the newest had reached a device", 0, newest(1), on, false],
    ["a device is still there: the push service had a bad minute", 1, newest(0), on, false],
    ["none ever went out", 0, null, on, false],
    ["every reminder's time is off", 0, newest(0), off, false],
    ["the devices couldn't be read", null, newest(0), on, false],
    ["the times couldn't be read", 0, newest(0), null, false],
  ])("%s", (_, devices, nudge, times, lost) => {
    expect(lostReminder(devices, nudge, times)).toEqual(lost ? nudge : null);
  });

  it("put away is for that one: a later one that reaches nobody is said again, the same day too", () => {
    device();
    const morning = newest(0);
    expect(isAway(morning)).toBe(false);
    putAway(morning);
    expect([morning, { ...morning, kind: "evening" }, { ...morning, day: "2026-12-11" }].map(isAway)).toEqual([true, false, false]);
  });
});

describe("on, on this device", () => {
  it("names a device as /api/settings does", async () => {
    expect(await deviceId("https://fcm.googleapis.com/fcm/send/pats-phone")).toBe("77ae54e57bd05f2f");
  });

  it("means the server still has the address this device holds", async () => {
    const listed = [{ id: await deviceId(OLD) }];
    device({ holds: OLD });
    expect([await isOn(listed), await isOn([])]).toEqual([true, false]);      // [] : it died, and the server dropped it
    device();
    expect(await isOn(listed)).toBe(false);
    device({ app: true }).stored.set("saxi.push", OLD);                       // the iPhone app keeps its own
    expect([await isOn(listed), await isOn([])]).toEqual([true, false]);
    device({ worker: false });                                                // the browser has no service worker: off, and it can be tapped
    expect(await isOn(listed)).toBe(false);
  });
});

describe("turning reminders on", () => {
  it("asks inside the tap, takes the old address away on both sides, then gets a fresh one", async () => {
    const d = device({ holds: OLD });
    const answer = turnOn(() => d.log.push("on"));
    expect(d.log).toEqual(["ask"]);                                           // before anything is waited for
    expect(await answer).toBeNull();
    expect(d.log).toEqual(["ask", `DELETE ${OLD}`, "browser lets go", "subscribe", `POST ${FRESH}`, "on"]);
  });

  it("keeps the old address when there is no connection", async () => {
    const d = device({ holds: OLD, offline: true });
    await expect(turnOn(nothing)).rejects.toThrow(AGAIN);                      // the browser thinks there is one
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    expect(await turnOn(nothing)).toBe(AGAIN);
    expect(d.holds).toBe(OLD);
  });

  it("a tap is answered within 20 s; the next one joins the try, and it still counts when it works after all", async () => {
    vi.useFakeTimers();
    const d = device({ takes: 30_000 });
    const first = turnOn(() => d.log.push("on"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await first).toBe(AGAIN);
    const second = turnOn(nothing);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await second).toBeNull();
    expect(d.log).toEqual(["ask", "subscribe", `POST ${FRESH}`, "on"]);        // one try, one address
  });

  it("says why it didn't work, in two rows under the mic at most", async () => {
    const reasons: Record<string, string | null> = {};
    device({ says: "denied" });
    reasons.browser = await turnOn(nothing);
    device({ says: "denied", ua: "iPhone Mobile/15E148" });                   // Saxi on the home screen
    reasons.homeScreen = await turnOn(nothing);
    device({ says: "denied", app: true });
    reasons.app = await turnOn(nothing);
    device({ status: 401 });
    reasons.signedOut = await turnOn(nothing);
    device();
    vi.stubGlobal("window", {});                                              // an iPhone's browser, Saxi not on the home screen
    reasons.unsupported = await turnOn(nothing);
    expect(reasons).toEqual({
      browser: expect.stringContaining("the browser's site settings"), homeScreen: expect.stringContaining("the iPhone's Settings"), app: reasons.homeScreen,
      signedOut: "Sign in first", unsupported: UNSUPPORTED,
    });
    expect(Object.values(reasons).filter((r) => r!.length > 90)).toEqual([]);  // a third row runs into "Waiting for you"
  });
});

describe("switching reminders off", () => {
  it.each([["a browser", false], ["the iPhone app", true]])("%s: the server's row first, then the device", async (_, app) => {
    const d = device({ holds: app ? null : OLD, app });
    if (app) d.stored.set("saxi.push", OLD);
    await turnOff();
    expect(d.log).toEqual([`DELETE ${OLD}`, app ? "unregister" : "browser lets go"]);
    expect(d.stored.size).toBe(0);
  });

  it.each([["a browser", false], ["the iPhone app", true]])("%s: stays on when the server still has the row, or Witness would ask about it", async (_, app) => {
    const d = device({ holds: app ? null : OLD, app, status: 500 });
    if (app) d.stored.set("saxi.push", OLD);
    await expect(turnOff()).rejects.toThrow();
    expect(d.log).toEqual([`DELETE ${OLD}`]);
    expect(await isOn([{ id: await deviceId(OLD) }])).toBe(true);
  });
});

it("a test always says how it went: one that finds this device's address dead switches it off here", () => {
  expect(testSays(true, null)).toContain("Sent.");
  expect(testSays(true, "The reminder didn't go through.")).toBe("The reminder didn't go through.");
  for (const problem of [null, "No device has reminders on"]) expect(testSays(false, problem)).toContain("didn't reach this device");
});

it("a reminder that takes the place of an unread one is heard again (public/sw.js); the browser wants a tag for that", () => {
  const handle: Record<string, (e: object) => void> = {}, shown: { tag: string; renotify: boolean }[] = [];
  const self = { addEventListener: (name: string, f: () => void) => { handle[name] = f; }, registration: { showNotification: (_: string, o: (typeof shown)[number]) => { shown.push(o); } } };
  new Function("self", readFileSync(new URL("../../../public/sw.js", import.meta.url), "utf8"))(self);
  for (const data of [{ json: () => ({ title: "Today", tag: "morning" }) }, { json: () => ({}) }, null]) handle.push({ data, waitUntil: () => {} });
  expect(shown.map((n) => [n.tag, n.renotify])).toEqual([["morning", true], ["saxi", true], ["saxi", true]]);
});
