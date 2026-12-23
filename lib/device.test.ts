import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const did = vi.hoisted(() => [] as string[]);                 // what happened, in order
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { signOut: async () => { did.push("the session ends"); } } }) }));
vi.mock("@/lib/capture/store", () => ({ listPending: async () => [] }));
vi.mock("@/lib/capture/upload", () => ({ flushPending: async () => [] }));
vi.mock("@/lib/notes/store", () => ({ flushOutbox: async () => {}, waitingIds: async () => new Set() }));

import { signOut } from "./device";

const HERE = "https://push.test/pats-device";
/** A browser or the iPhone app, with reminders on when `on`. `answers`: whether the server does. */
function device({ app = false, on = true, answers = true }) {
  const storage = new Map<string, string>(app && on ? [["saxi.push", HERE]] : []);
  const local = { getItem: (k: string) => storage.get(k) ?? null, removeItem: (k: string) => storage.delete(k), clear: () => storage.clear() };
  const held = !app && on ? { endpoint: HERE, unsubscribe: async () => { did.push("the browser lets go"); } } : null;
  vi.stubGlobal("navigator", { userAgent: app ? "iPhone SaxiApp/1" : "Chrome/1", serviceWorker: { getRegistration: async () => ({ pushManager: { getSubscription: async () => held } }) } });
  vi.stubGlobal("window", { Capacitor: { nativePromise: async (_: string, method: string) => { did.push(method); } } });
  vi.stubGlobal("self", {});
  vi.stubGlobal("document", { cookie: "" });
  vi.stubGlobal("localStorage", local);
  vi.stubGlobal("sessionStorage", local);
  vi.stubGlobal("indexedDB", { databases: async () => [], deleteDatabase: () => { const r = { onsuccess: () => {} }; queueMicrotask(() => r.onsuccess()); return r; } });
  vi.stubGlobal("location", { replace: (to: string) => { did.push(to); } });
  vi.stubGlobal("fetch", (url: string, init: { method: string; body: string }) => {
    did.push(`${init.method} ${url} ${init.body}`);
    return answers ? Promise.resolve(Response.json({ ok: true })) : new Promise(() => {});
  });
}
beforeEach(() => { did.length = 0; });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("signing out", () => {
  const told = `DELETE /api/push ${JSON.stringify({ endpoint: HERE, signedOut: true })}`;

  it.each([["a browser", false, "the browser lets go"], ["the iPhone app", true, "unregister"]])("%s with reminders on tells the server it's a sign-out while the session still stands", async (_, app, letsGo) => {
    device({ app });
    await signOut();
    expect(did).toEqual([told, "the session ends", letsGo, "/login"]);
  });

  it("says nothing about reminders that were off", async () => {
    device({ on: false });
    await signOut();
    expect(did).toEqual(["the session ends", "/login"]);
  });

  it("goes on without a server that doesn't answer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    device({ answers: false });
    const done = signOut();
    await vi.advanceTimersByTimeAsync(1500);
    await done;
    expect(did.at(-1)).toBe("/login");
  });
});
