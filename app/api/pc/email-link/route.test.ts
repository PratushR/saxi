import { beforeEach, expect, it, vi } from "vitest";
import { sendEmail } from "@/lib/email";
import { POST } from "./route";

// No network, no database: who is signed in, the day's counter and the account are made up, and sendEmail only records.
const ME = "00000000-0000-4000-a000-000000000001";
let signedIn: string | null = ME;
let room: { data: unknown; error: unknown } = { data: true, error: null };
const rpc = vi.fn(async () => room);
const account = { data: { display_name: "Sam" }, error: null };
const table = { select: () => table, eq: () => table, maybeSingle: async () => account };
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc, from: () => table,
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: { id, email: id === ME ? "sam@example.com" : "someone-else@example.com" } } }) } },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ getUserId: async () => signedIn }));
vi.mock("@/lib/email", async (original) => ({ ...(await original<typeof import("@/lib/email")>()), sendEmail: vi.fn() }));

beforeEach(() => { signedIn = ME; room = { data: true, error: null }; rpc.mockClear(); vi.mocked(sendEmail).mockReset().mockResolvedValue("id"); });

it("sends the link to the account's own address, says which, and counts it under this person's 3 a day", async () => {
  const res = await POST();
  expect([res.status, await res.json()]).toEqual([200, { to: "sam@example.com" }]);
  expect(vi.mocked(sendEmail).mock.calls).toEqual([["sam@example.com", "Your link to Saxi Watcher", expect.stringMatching(/^Hi Sam,[^]*\nhttps:\/\/www\.saxi\.me\/watcher\n/)]]);
  expect(rpc.mock.calls).toEqual([["take_quota", expect.objectContaining({ p_key: `user:${ME}:watcher-link`, p_amount: 1, p_cap: 3 })]]);
});

it("sends nothing to someone who isn't signed in, or after the third that day", async () => {
  signedIn = null;
  expect((await POST()).status).toBe(401);
  expect(rpc).not.toHaveBeenCalled();
  signedIn = ME;
  room = { data: false, error: null };
  expect((await POST()).status).toBe(429);
  room = { data: null, error: { message: "secret details" } };       // a counter that is down isn't a yes
  expect((await POST()).status).toBe(500);
  expect(sendEmail).not.toHaveBeenCalled();
});

it("says so when the email didn't go out, without the provider's words", async () => {
  vi.mocked(sendEmail).mockRejectedValue(new Error("Resend answered 429: secret details"));
  const res = await POST();
  expect([res.status, await res.json()]).toEqual([500, { error: "That didn't go through." }]);
});
