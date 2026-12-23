import { expect, it, vi } from "vitest";
import { GET, PATCH } from "./route";

// No network, no database: every read answers `row`, and what was saved is kept. The user is `who`.
const row = { order_on: false };
let who: { id: string; owner?: boolean } = { id: "me" };
const saved: unknown[] = [];
const fake = {
  from: () => {
    const q: object = new Proxy({}, {
      get: (_, op) => op === "then"
        ? (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(ok, no)
        : (...args: unknown[]) => {
          if (op === "update") saved.push(args[0]);
          return op === "maybeSingle" || op === "single" ? Promise.resolve({ data: row, error: null }) : q;
        },
    });
    return q;
  },
};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fake, getUserId: async () => who.id }));   // hoisted above the imports
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => fake }));
vi.mock("@/lib/request-user", () => ({ currentUser: () => who }));
vi.mock("@/lib/integrations", () => ({ listIntegrations: async () => [] }));
vi.mock("@/lib/tick/run", () => ({ JOBS: [] }));

const patch = (body: unknown) => PATCH(new Request("http://saxi.test/api/settings", { method: "PATCH", body: JSON.stringify(body) }));

it("the switch for the order: offered to the owner of app.saxi.me, not to someone who runs their own copy; saved as on or off and nothing else", async () => {
  expect(await (await GET()).json()).toMatchObject({ owner: false, settings: { order_on: false } });
  who = { id: "me", owner: true };
  for (const [mode, owner] of [["", false], ["live", true]] as const) {
    vi.stubEnv("BILLING_MODE", mode);
    expect(await (await GET()).json()).toMatchObject({ owner });
  }
  vi.unstubAllEnvs();
  expect((await patch({ order_on: true })).status).toBe(200);
  expect((await patch({ order_on: "yes" })).status).toBe(400);
  expect(saved).toEqual([{ order_on: true }]);
});
