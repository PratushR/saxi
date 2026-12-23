import { beforeEach, describe, expect, it, vi } from "vitest";

// The real database client, on a network played by this test.
const net = vi.hoisted(() => ({ asked: [] as string[], answer: (async () => new Response()) as (table: string, signal?: AbortSignal) => Promise<Response> }));
vi.mock("@/lib/supabase/server", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const fetch = (url: RequestInfo | URL, init?: RequestInit) => {
    const table = new URL(String(url)).pathname.split("/").at(-1)!;
    net.asked.push(table);
    return net.answer(table, init?.signal ?? undefined);
  };
  return { createClient: async () => createClient("http://db.test", "anon", { global: { fetch } }), getUserId: async () => "pat" };
});
vi.mock("./capture-screen", () => ({ CaptureScreen: () => null }));
vi.mock("@/components/guides", () => ({ FirstVisitGuide: () => null }));

import CapturePage from "./page";

const lost = async () => ((await CapturePage()).props as { children: { props: { lost: unknown } }[] }).children[0].props.lost;
const nudge = { kind: "morning", day: "2026-12-10", sent: 0 };
const answers = async (table: string) => ({
  entries: () => Response.json([]),
  push_subscriptions: () => new Response(null, { headers: { "content-range": "*/0" } }),
  nudges_log: () => Response.json(nudge),
  settings: () => Response.json({ morning_brief_at: "08:30:00", debrief_nudge_at: null, weekly_review_at: null }),
}[table]!());
beforeEach(() => { net.asked = []; net.answer = answers; });

describe("the first screen and reminders that stopped", () => {
  it("knows about them", async () => {
    expect(await lost()).toEqual(nudge);
  });

  it.each<[string, (signal?: AbortSignal) => Promise<Response>]>([
    ["answer 503", async () => new Response(null, { status: 503 })],
    ["lose the connection", async () => { throw new TypeError("fetch failed"); }],
    ["don't answer", (signal) => new Promise((_, no) => signal?.addEventListener("abort", () => no(signal.reason)))],
  ])("its reads %s: asked once and not waited for, the mic is on this page", async (_, broken) => {
    net.answer = (table, signal) => (table === "entries" ? answers(table) : broken(signal));
    expect(await lost()).toBeNull();
    expect(net.asked.sort()).toEqual(["entries", "entries", "nudges_log", "push_subscriptions", "settings"]);
  }, 6000);                                                                   // the client's own tries take 7 s
});
