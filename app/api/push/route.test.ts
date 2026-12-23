import { beforeEach, expect, it, vi } from "vitest";

// No network, no database: a query takes any chain of calls, and `db` says what comes back.
const PAT = "00000000-0000-4000-8000-000000000001";
const PHONE = "https://api.push.apple.com/3/device/pats-phone";
const db = vi.hoisted(() => ({ gone: true, left: 0, marked: [] as unknown[] }));
type Op = [string, unknown[]];
const query = (answer: (ops: Op[]) => object) => {
  const ops: Op[] = [];
  const q: object = new Proxy({}, { get: (_, op) => op === "then"
    ? (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve(answer(ops)).then(ok, no)
    : (...args: unknown[]) => { ops.push([String(op), args]); return q; } });
  return q;
};
vi.mock("@/lib/supabase/server", () => ({
  getUserId: async () => PAT,
  createClient: async () => ({ from: (table: string) => query((ops) => table === "nudges_log" ? { data: { id: 7 }, error: null }
    : ops[0][0] === "delete" ? { data: db.gone ? [{ endpoint: PHONE }] : [], error: null } : { count: db.left, error: null }) }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: (table: string) => query((ops) => { db.marked.push([table, ...ops]); return { error: null }; }) }) }));

import { DELETE } from "./route";

const off = (more: object = {}) => DELETE(new Request("http://saxi.test/api/push", { method: "DELETE", body: JSON.stringify({ endpoint: PHONE, ...more }) }));
beforeEach(() => { db.gone = true; db.left = 0; db.marked = []; });

it("a sign-out that takes the last device: the newest reminder counts as lost, so Witness offers reminders again", async () => {
  expect((await off({ signedOut: true })).status).toBe(200);
  expect(db.marked).toEqual([["nudges_log", ["update", [{ sent: 0 }]], ["eq", ["id", 7]], ["eq", ["user_id", PAT]]]]);
});

it("not when they were switched off by hand, another device is left, or this one had none", async () => {
  await off();
  db.left = 1;
  await off({ signedOut: true });
  db.left = 0;
  db.gone = false;
  await off({ signedOut: true });
  expect(db.marked).toEqual([]);
});
