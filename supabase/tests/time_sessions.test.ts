// The timer's database guarantees, against the real project DB as the owner, on year-2000 times, then
// deletes what it made. It never touches a real running timer: if one is running, the running-timer
// test is skipped (see memory: timer test hazard). Skipped without .env keys.
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";

try { process.loadEnvFile(".env"); } catch { /* no .env: suite is skipped */ }
const hasDb = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);

describe.skipIf(!hasDb)("time_sessions", () => {
  const admin = hasDb ? createAdminClient() : (null as never);
  let userId = "";
  let realRunning = true;
  const made: string[] = [];

  beforeAll(async () => {
    userId = await getOwnerId(admin);
    const { data } = await admin.from("time_sessions").select("id").eq("user_id", userId).is("ended_at", null);
    realRunning = (data ?? []).length > 0;
  });
  afterAll(async () => {
    if (made.length) await admin.from("time_sessions").delete().in("id", made);
  });

  const insert = async (row: Record<string, string | null>) => {
    const r = await admin.from("time_sessions").insert({ user_id: userId, ...row }).select("id").single();
    if (r.data) made.push(r.data.id);
    return r;
  };

  it("allows only one running timer per user", async ({ skip }) => {
    if (realRunning) skip();
    const first = await insert({ started_at: "2000-01-01T10:00:00Z" });
    expect(first.error).toBeNull();
    const second = await insert({ started_at: "2000-01-01T10:05:00Z" });
    expect(second.error?.code).toBe("23505");
    await admin.from("time_sessions").update({ ended_at: "2000-01-01T11:00:00Z" }).eq("id", first.data!.id);
  });

  it("refuses a session that ends before it starts", async () => {
    const r = await insert({ started_at: "2000-01-02T10:00:00Z", ended_at: "2000-01-02T09:00:00Z" });
    expect(r.error?.code).toBe("23514");
  });

  it("is invisible to signed-out visitors", async () => {
    const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      auth: { persistSession: false },
    });
    const { data, error } = await anon.from("time_sessions").select("id").limit(1);
    expect(error !== null || (data ?? []).length === 0).toBe(true);
  });
});
