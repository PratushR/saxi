import { readdirSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => { process.env.NEXT_PUBLIC_STORE_APPS = "1"; });   // read once, when lib/stores.ts loads

// The browser's draw of a page: on the server's, nobody knows yet whether it is inside an app.
vi.mock("react", async (original) => ({ ...(await original<object>()), useSyncExternalStore: (_: unknown, now: () => unknown) => now() }));

import CheatcodesPage from "@/app/(sakshi)/more/cheatcodes/page";
import { storeHere, StoreButtons } from "@/components/store-buttons";
import { config } from "@/proxy";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15";
const ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Mobile Safari/537.36";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36";

type Visit = { ua: string; touch?: number; search?: string; standalone?: boolean; homeScreen?: boolean };

/** The browser of this visit, as the page sees it. */
function visit({ ua, touch = 0, search = "", standalone = false, homeScreen }: Visit) {
  const tab = new Map<string, string>();
  vi.stubGlobal("window", {});
  vi.stubGlobal("document", { referrer: "" });
  vi.stubGlobal("location", { search });
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => tab.get(k) ?? null, setItem: (k: string, v: string) => tab.set(k, v) });
  vi.stubGlobal("navigator", { userAgent: ua, maxTouchPoints: touch, standalone: homeScreen });
  vi.stubGlobal("matchMedia", () => ({ matches: standalone }));
}
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("which store buttons a device gets", () => {
  it.each<[string, Visit, string]>([
    ["an iPhone", { ua: IPHONE }, "https://apps.apple.com/app/id6842933141"],
    ["an iPad, which calls itself a Mac", { ua: MAC, touch: 5 }, "https://apps.apple.com/app/id6842933141"],
    ["an Android phone", { ua: ANDROID }, "https://play.google.com/store/apps/details?id=me.saxi.app"],
    ["a Mac", { ua: MAC }, "https://www.saxi.me/watcher"],
    ["a Windows laptop with a touch screen", { ua: WINDOWS, touch: 10 }, "https://www.saxi.me/watcher"],
  ])("%s", (_, on, leads) => {
    visit(on);
    const html = renderToStaticMarkup(createElement(StoreButtons, { store: storeHere()! }));
    expect([...html.matchAll(/<a href="([^"]*)"/g)].map((m) => m[1])).toEqual([leads]);
  });

  it.each<[string, Visit]>([
    ["the iPhone app", { ua: `${IPHONE} SaxiApp/1.0` }],
    ["the Android app", { ua: ANDROID, search: "?play" }],
    ["the web app on an iPhone's home screen", { ua: IPHONE, homeScreen: true }],
    ["the web app on an Android phone", { ua: ANDROID, standalone: true }],
    ["the web app on a computer", { ua: WINDOWS, standalone: true }],
  ])("none inside %s", (_, on) => {
    visit(on);
    expect(storeHere()).toBeNull();
  });

  it("none on a copy without the store apps", async () => {
    vi.stubEnv("NEXT_PUBLIC_STORE_APPS", "");
    vi.resetModules();
    const copy = await import("@/components/store-buttons");
    visit({ ua: IPHONE });
    expect(copy.storeHere()).toBeNull();
  });
});

describe("Cheatcodes, Get set up", () => {
  const rows = (page: typeof CheatcodesPage) => {
    const html = renderToStaticMarkup(createElement(page)).split("</section>")[0];
    return ["Get the app", "Install on Android", "Install on iPhone (Safari)", "Install on iPhone (Chrome)", "Install on a laptop"].filter((title) => html.includes(title));
  };

  it("one row for the app in place of the phones' clips, and not even that inside an app", () => {
    visit({ ua: WINDOWS });
    expect(rows(CheatcodesPage)).toEqual(["Get the app", "Install on a laptop"]);
    visit({ ua: `${IPHONE} SaxiApp/1.0` });
    expect(rows(CheatcodesPage)).toEqual(["Install on a laptop"]);
  });

  it("the clips stay on a copy without the store apps", async () => {
    vi.stubEnv("NEXT_PUBLIC_STORE_APPS", "");
    vi.resetModules();
    const copy = await import("@/app/(sakshi)/more/cheatcodes/page");
    visit({ ua: IPHONE });
    expect(rows(copy.default)).toEqual(["Install on Android", "Install on iPhone (Safari)", "Install on iPhone (Chrome)", "Install on a laptop"]);
  });
});

it("nothing in public/ passes the sign-in check: a picture there would spend the code of a computer waiting to be linked (lib/supabase/proxy.ts)", () => {
  const pages = new RegExp(`^${config.matcher[0]}$`);
  expect(pages.test("/login/welcome")).toBe(true);
  expect(readdirSync("public").filter((name) => pages.test(`/${name}/a`))).toEqual([]);
});
