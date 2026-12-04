import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addDays, localDay } from "@/lib/time";
import { GET, POST } from "./route";

// No network, no database: the admin client is a fake that records every call and answers `result`.
const OWNER = "00000000-0000-4000-a000-000000000001";
type Call = { table: string; ops: [string, unknown[]][] };
let calls: Call[] = [];
let result: { data: unknown; error: unknown } = { data: null, error: null };
const fake = {
  from(table: string) {
    const call: Call = { table, ops: [] };
    calls.push(call);
    const q: object = new Proxy({}, {
      get: (_, op) => op === "then"
        ? (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve(result).then(ok, no)
        : (...args: unknown[]) => { call.ops.push([String(op), args]); return q; },
    });
    return q;
  },
};
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => fake, getOwnerId: async () => OWNER }));   // hoisted above the imports

const SECRET = "test-reps-secret";
const req = (method: string, body?: unknown, auth: string | null = `Bearer ${SECRET}`) => new Request("http://saxi.test/api/reps", {
  method, headers: { ...(auth && { authorization: auth }), "content-type": "application/json" },
  ...(body !== undefined && { body: typeof body === "string" ? body : JSON.stringify(body) }),
});
const today = localDay();
const day = (over: Record<string, unknown> = {}) => ({
  habitId: "affirmations", habit: "Affirmations", localDate: today, count: 108,
  firstAt: "2026-11-25T07:04:11.120+05:30", lastAt: "2026-11-25T21:10:00.000+05:30", ...over,
});
const op = (c: Call, name: string) => c.ops.filter(([n]) => n === name).map(([, args]) => args);

beforeEach(() => { process.env.REPS_SECRET = SECRET; calls = []; result = { data: null, error: null }; });
afterEach(() => { delete process.env.REPS_SECRET; });

describe("/api/reps guard", () => {
  it("answers 503 and touches nothing while REPS_SECRET isn't set", async () => {
    delete process.env.REPS_SECRET;
    expect((await GET(req("GET"))).status).toBe(503);
    expect((await POST(req("POST", { days: [day()] }))).status).toBe(503);
    expect(calls).toEqual([]);
  });
  it("answers 401 to a wrong or missing secret", async () => {
    for (const auth of [null, "Bearer nope", `Basic ${SECRET}`, SECRET, `Bearer ${SECRET}x`]) {
      expect((await GET(req("GET", undefined, auth))).status).toBe(401);
      expect((await POST(req("POST", { days: [day()] }, auth))).status).toBe(401);
    }
    expect(calls).toEqual([]);
  });
});

describe("POST /api/reps", () => {
  it("refuses bodies that aren't days", async () => {
    const bad = [
      "not json", {}, { days: "x" }, { days: Array.from({ length: 61 }, () => day()) },
      { days: [day({ count: -1 })] }, { days: [day({ count: 1.5 })] }, { days: [day({ count: 100_001 })] },
      { days: [day({ habitId: "a:b" })] }, { days: [day({ habitId: "x".repeat(65) })] }, { days: [day({ habitId: "" })] },
      { days: [day({ habit: "\u0000\n\t" })] }, { days: [day({ habit: "x".repeat(61) })] },
      { days: [day({ localDate: "2026-02-30" })] }, { days: [day({ localDate: addDays(today, 3) })] },
      { days: [day({ localDate: addDays(today, -401) })] }, { days: [day({ localDate: "25-11-2026" })] }, { days: [day({ localDate: "2026-13-01" })] },
      { days: [day({ lastAt: "yesterday" })] }, { days: [day({ firstAt: "2026-11-25" })] },
    ];
    for (const body of bad) expect((await POST(req("POST", body))).status, JSON.stringify(body).slice(0, 80)).toBe(400);
    expect(calls).toEqual([]);
  });

  it("keeps one 'note' line per habit and day, upserted on its reps key, as the owner", async () => {
    const res = await POST(req("POST", { days: [day({ user_id: "someone-else", habit: "  Affirm\u202Eations\n " })] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(calls.map((c) => c.table)).toEqual(["events"]);
    const [rows, options] = op(calls[0], "upsert")[0];
    expect(options).toEqual({ onConflict: "user_id,source,external_ref" });
    expect(rows).toEqual([{
      user_id: OWNER, occurred_on: today, occurred_at: "2026-11-25T21:10:00.000+05:30", type: "note", source: "system",
      external_ref: `reps:affirmations:${today}`, text: "Affirmations: 108 reps",
      meta: { reps: { habit_id: "affirmations", habit: "Affirmations", count: 108, first_at: "2026-11-25T07:04:11.120+05:30", last_at: "2026-11-25T21:10:00.000+05:30" } },
    }]);
  });

  it("removes the line on a count of 0, only the owner's and only Reps' own", async () => {
    expect((await POST(req("POST", { days: [day({ count: 0 })] }))).status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].table).toBe("events");
    expect(calls[0].ops).toEqual([
      ["delete", []], ["eq", ["user_id", OWNER]], ["eq", ["source", "system"]], ["in", ["external_ref", [`reps:affirmations:${today}`]]],
    ]);
  });

  it("the same day twice in one call: the last one counts; sending it again writes the same", async () => {
    const body = { days: [day({ count: 5 }), day({ count: 9 }), day({ habitId: "walk", habit: "Walk", count: 1 })] };
    await POST(req("POST", body));
    await POST(req("POST", body));
    expect(calls).toHaveLength(2);
    const [first, second] = calls.map((c) => op(c, "upsert")[0][0] as { text: string; user_id: string }[]);
    expect(first.map((r) => r.text)).toEqual(["Affirmations: 9 reps", "Walk: 1 rep"]);
    expect(second).toEqual(first);
    expect(first.every((r) => r.user_id === OWNER)).toBe(true);
  });

  it("takes days up to 2 ahead and 400 back", async () => {
    expect((await POST(req("POST", { days: [day({ localDate: addDays(today, 2) }), day({ localDate: addDays(today, -400) })] }))).status).toBe(200);
  });

  it("an empty list is fine and writes nothing", async () => {
    expect((await POST(req("POST", { days: [] }))).status).toBe(200);
    expect(calls).toEqual([]);
  });

  it("says 500 without the database's words when a write fails", async () => {
    result = { data: null, error: { code: "23514", message: "secret details" } };
    const res = await POST(req("POST", { days: [day()] }));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
  });
});

describe("GET /api/reps", () => {
  it("returns the owner's note titled 'the one' (any case), reading only notes", async () => {
    result = { data: [
      { title: "the one more", body: "no", updated_at: "2026-11-25T10:00:00+00:00" },
      { title: " The One ", body: "I am…\n\n---\nstrategy", updated_at: "2026-11-24T08:00:00.5+00:00" },
    ], error: null };
    const res = await GET(req("GET"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ title: " The One ", body: "I am…\n\n---\nstrategy", updatedAt: "2026-11-24T08:00:00.500Z" });
    expect(calls.map((c) => c.table)).toEqual(["notes"]);
    expect(op(calls[0], "eq")).toEqual([["user_id", OWNER]]);
    expect(op(calls[0], "is")).toEqual([["trashed_at", null]]);
  });
  it("404 when there's no such note", async () => {
    result = { data: [{ title: "something else", body: "", updated_at: "2026-11-25T10:00:00Z" }], error: null };
    expect((await GET(req("GET"))).status).toBe(404);
  });
});
