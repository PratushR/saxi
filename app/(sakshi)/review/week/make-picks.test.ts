import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fill, MakePicks } from "./make-picks";

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("the button names the day of its heading on the server too, where nobody knows their zone", () => {
  vi.setSystemTime("2026-12-13T18:05:00-05:00");              // Sunday evening in New York; already Monday in the default zone
  const html = renderToStaticMarkup(createElement(MakePicks, { reviewId: "r", count: 3, day: "2026-12-14", today: "2026-12-13" }));
  expect(html).toContain("Make these Monday&#x27;s 3");
});

it("after the tap: the day that was filled, and Today only when it is today's", async () => {
  vi.setSystemTime("2026-12-26T18:05:00+05:30");              // Saturday, Sunday off
  vi.stubGlobal("fetch", async () => Response.json({ day: "2026-12-28", picks: [] }));
  expect(await fill("r")).toEqual({ done: "Picked for Mon 28 Dec." });
  vi.stubGlobal("fetch", async () => Response.json({ day: "2026-12-26", picks: [] }));
  expect(await fill("r")).toEqual({ done: "Picked for today. They're on Today and in Tasks." });
});

it("says when it didn't go through, a lost connection included, so the button is free again", async () => {
  const again = { error: "That didn't go through. Try again in a moment." };
  vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
  expect(await fill("r")).toEqual(again);
  vi.stubGlobal("fetch", async () => new Response("{\"day\":"));    // it broke off on the way back
  expect(await fill("r")).toEqual(again);
  vi.stubGlobal("fetch", async () => Response.json({ error: "None of these tasks is still open." }, { status: 409 }));
  expect(await fill("r")).toEqual({ error: "None of these tasks is still open." });
});
