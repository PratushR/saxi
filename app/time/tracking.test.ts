import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { mailLink, TrackingSheet } from "./tracking";

const stores = vi.hoisted(() => ({ on: true }));
vi.mock("@/lib/stores", () => ({ get STORE_APPS() { return stores.on; } }));
afterEach(() => { stores.on = true; vi.unstubAllGlobals(); });

/** The sheet as it opens on a phone or a computer. `seen`: when a computer last sent something. */
function sheet(phone: boolean, seen: string | null = null) {
  vi.stubGlobal("matchMedia", () => ({ matches: phone }));
  const tracking = { last_seen: seen, device: null, paused_until: null, screen: true, witnessing: null, filing: false };
  return renderToStaticMarkup(createElement(TrackingSheet, { tracking, now: new Date("2026-12-24T10:00:00Z"), onAction: () => {}, onClose: () => {} }));
}

it("Email me the link: on a phone while no computer is tracked, and only on Saxi's own service", () => {
  expect(sheet(true)).toContain("Email me the link");
  expect(sheet(false)).not.toContain("Email me the link");
  expect(sheet(true, "2026-12-24T09:59:00Z")).not.toContain("Email me the link");
  stores.on = false;
  expect(sheet(true)).not.toContain("Email me the link");
  expect(sheet(true)).toContain("saxi.me/watcher");                 // the box itself reads as before
});

it("after the tap: the address it went to, or why it didn't go out, a lost connection included", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ to: "sam@example.com" }));
  expect(await mailLink()).toEqual({ to: "sam@example.com" });
  vi.stubGlobal("fetch", async () => Response.json({ error: "Look in your spam folder too." }, { status: 429 }));
  expect(await mailLink()).toEqual({ error: "Look in your spam folder too." });
  vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
  expect(await mailLink()).toEqual({ error: "That didn't go through. Try again in a moment." });
});
