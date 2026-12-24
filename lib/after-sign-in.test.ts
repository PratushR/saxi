import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/consent/route";
import { GET } from "@/app/auth/callback/route";
import { nextCookie, settingsPart, signedInPath } from "./after-sign-in";
import { TERMS_VERSION } from "./legal";
import { updateSession } from "./supabase/proxy";

// No network: the login token says `claims`, the database has `agreed` earlier agreements, `gone` is what the route deleted.
let claims: Record<string, string> | null, agreed: number, gone: string[];
const rows: object = new Proxy({}, { get: (_, op) => (op === "then" ? (ok: (v: unknown) => void) => ok({ data: null, error: null, count: agreed }) : () => rows) });
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getClaims: async () => ({ data: claims && { claims } }), exchangeCodeForSession: async () => ({ error: null }) }, from: () => rows }) }));   // hoisted above the imports
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ auth: { admin: { getUserById: async () => ({ data: { user: null } }) } }, from: () => rows }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined, delete: (name: string) => gone.push(name) }) }));
beforeEach(() => { claims = { sub: "pat", consent: TERMS_VERSION }; agreed = 1; gone = []; });

/** Where the proxy sends a request, if anywhere, and whether it used the cookie up. */
const open = async (path: string, cookie = "next=plan", mode: string | null = "navigate") => {
  const res = await updateSession(new NextRequest(`https://app.saxi.test${path}`, { headers: { cookie, ...(mode && { "sec-fetch-mode": mode }) } }));
  return { to: res.headers.get("location")?.replace("https://app.saxi.test", ""), used: res.cookies.get("next")?.value === "" };
};
const stays = { to: undefined, used: false };
const JUNK = ["", "Plan", "plans", "plan#x", "plan/../../x", "account", "constructor", "//evil.example", "https://evil.example", "error=access_denied"];

describe("the part of Settings someone signs in for", () => {
  it("is one of four words, kept for 15 minutes in a cookie that comes back from Google and Apple", () => {
    for (const part of ["plan", "reminders", "invite", "privacy"]) {
      expect(settingsPart(part)).toBe(part);
      expect(nextCookie(`#${part}`)).toBe(`next=${part}; Max-Age=900; path=/; SameSite=Lax; Secure`);
    }
    for (const word of JUNK) expect([settingsPart(word), nextCookie(`#${word}`)], word).toEqual([undefined, undefined]);
    expect([settingsPart(undefined), nextCookie("")]).toEqual([undefined, undefined]);
  });

  it("opens once they're in, once", async () => {
    for (const part of ["plan", "reminders", "invite", "privacy"])
      for (const path of ["/capture", "/login"]) expect(await open(path, `next=${part}`)).toEqual({ to: `/settings#${part}`, used: true });
    expect(await open("/capture", "next=plan", null)).toEqual({ to: "/settings#plan", used: true });   // an older browser doesn't say how it asks
    expect(await open("/capture", "")).toEqual(stays);                                                 // none asked for, or its 15 minutes are over
    expect(await open("/login", "")).toEqual({ to: "/capture", used: false });
  });

  it("is reached by /login: the Android app would take /capture out of the browser", async () => {
    for (const [cookie, to] of [["", "/capture"], ["tz=UTC; wasnext=plan", "/capture"], ["next=plan", "/login"], ["tz=UTC; next=plan", "/login"]]) {
      expect(signedInPath(cookie), cookie).toBe(to);
      const back = await GET(new Request("https://app.saxi.test/auth/callback?code=one-time", { headers: { cookie } }));   // from Google and Apple
      expect(back.headers.get("location"), cookie).toBe(`https://app.saxi.test${to}`);
    }
  });

  it("is never another address, whatever the cookie says", async () => {
    for (const word of JUNK) expect(await open("/capture", `next=${word}`), word).toEqual(stays);
  });

  it("waits for signing in, for the Terms and for linking a computer", async () => {
    expect(await open("/capture", "link=ABCD2345; next=plan")).toEqual({ to: "/link?code=ABCD2345", used: false });
    claims = { sub: "pat", consent: "an older version" };
    expect(await open("/capture")).toEqual({ to: "/login/welcome", used: false });
    expect(await open("/login/welcome")).toEqual(stays);
    claims = null;
    expect(await open("/login")).toEqual(stays);
    expect(await open("/settings")).toEqual({ to: "/login", used: false });
  });

  it("keeps the Play app's mark on every trip, or Plan would show prices inside the app", async () => {
    expect(await open("/capture?play")).toEqual({ to: "/settings?play#plan", used: true });
    expect(await open("/login?play&x=1", "")).toEqual({ to: "/capture?play", used: false });
    claims = { sub: "pat", consent: "an older version" };
    expect(await open("/capture?play", "")).toEqual({ to: "/login/welcome?play", used: false });
    claims = null;
    expect(await open("/today?play", "")).toEqual({ to: "/login?play", used: false });
  });

  it("isn't used up by the app fetching its tabs ahead of time, or by any other page", async () => {
    expect(await open("/capture", "next=plan", "cors")).toEqual(stays);
    for (const path of ["/settings", "/today", "/time"]) expect(await open(path)).toEqual(stays);
  });

  it("is dropped at someone's first agreement (their first debrief comes next), not when they agree to new Terms", async () => {
    const agree = async () => (await POST(new Request("https://app.saxi.test/api/consent", { method: "POST", body: JSON.stringify({ version: TERMS_VERSION, terms: true, ai: true, marketing: false }) }))).json();
    expect(await agree()).toEqual({ first: false, invited: false });
    expect(gone).toEqual([]);
    agreed = 0;
    expect(await agree()).toEqual({ first: true, invited: false });
    expect(gone).toEqual(["next"]);
  });
});
