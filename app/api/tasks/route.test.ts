import { expect, it, vi } from "vitest";
import { addDays, localDay } from "@/lib/time";
import { GET } from "./route";

// No network, no database: the client answers from here and keeps what was asked of the picks.
const today = localDay();
const picks = [{ day: addDays(today, -3), rank: 1, item_id: "old" }, { day: today, rank: 1, item_id: "a" }, { day: today, rank: 2, item_id: "b" }];
let settings: { data: unknown; error: unknown } = { data: null, error: null };
let asked: [string, unknown[]][] = [];
const fake = {
  from(table: string) {
    const result = table === "settings" ? settings : { data: table === "focus" ? picks : table === "time_sessions" ? null : [], error: null };
    const q: object = new Proxy({}, {
      get: (_, op) => op === "then"
        ? (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve(result).then(ok, no)
        : (...args: unknown[]) => { if (table === "focus") asked.push([String(op), args]); return q; },
    });
    return q;
  },
};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fake, getUserId: async () => "me" }));   // hoisted above the imports

it("with the switch on, the last 14 days' picks come as the order; today's picks stay today's alone", async () => {
  settings = { data: { order_on: true }, error: null };
  asked = [];
  expect(await (await GET()).json()).toMatchObject({ picks: ["a", "b"], order: { picks } });
  expect(asked).toEqual(expect.arrayContaining([["gte", ["day", addDays(today, -13)]], ["lte", ["day", today]]]));
});
it("off, no settings row, or a read that breaks: no order, and the list still comes", async () => {
  for (settings of [{ data: { order_on: false }, error: null }, { data: null, error: null }, { data: null, error: { message: "column settings.order_on does not exist" } }]) {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ tasks: [], picks: ["a", "b"], order: null });
  }
});
