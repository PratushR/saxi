// The tick in parts (lib/tick/run.ts) on the live project, with throwaway people: everyone is handed out once, and a
// part works only its own people, stops at its deadline and says how many it left. Skipped without .env keys.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAdminClient } from "@/lib/supabase/admin";
import { pruneHistory, runTick, tickPeople } from "@/lib/tick/run";

try { process.loadEnvFile(".env"); } catch { /* no .env: suite is skipped */ }
const hasDb = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
const PARTS = 999;                                            // marks this file's tick_runs rows

describe.skipIf(!hasDb)("the tick in parts", () => {
  const admin = hasDb ? createAdminClient() : (null as never);
  const ids: string[] = [];

  beforeAll(async () => {
    for (let i = 0; i < 3; i++) {
      const made = await admin.auth.admin.createUser({ email: `zz-tick-${crypto.randomUUID().slice(0, 8)}@example.com`, email_confirm: true });
      if (made.error) throw made.error;
      ids.push(made.data.user.id);
    }
  }, 30_000);

  afterAll(async () => {
    for (const id of ids) await admin.auth.admin.deleteUser(id);
    await admin.from("tick_runs").delete().eq("parts", PARTS);
  }, 30_000);

  it("hands everyone out once", async () => {
    const parts = await tickPeople(admin, 2);
    const all = parts.flat();
    expect(new Set(all).size).toBe(all.length);
    expect(ids.every((id) => all.includes(id))).toBe(true);
    expect(parts.slice(0, -1).every((p) => p.length === 2)).toBe(true);
  });

  it("works its own people until the deadline and counts the rest", async () => {
    const part = { users: ids, part: 1, parts: PARTS };
    expect(await runTick(new Date(), ["cleanup"], { ...part, deadline: Date.now() - 1 })).toMatchObject({ people: 3, done: 0, cut_off: 3 });
    expect(await runTick(new Date(), ["cleanup"], { ...part, deadline: Date.now() + 60_000 })).toMatchObject({ people: 3, done: 3, cut_off: 0 });
    const runs = await admin.from("job_runs").select("user_id").eq("job", "cleanup").gte("started_at", new Date(Date.now() - 120_000).toISOString());
    expect(new Set((runs.data ?? []).map((r) => r.user_id))).toEqual(new Set(ids));   // nobody outside the part
    const logged = await admin.from("tick_runs").select("people, done, cut_off, finished_at").eq("parts", PARTS).order("id");
    expect(logged.data).toMatchObject([{ people: 3, done: 0, cut_off: 3 }, { people: 3, done: 3, cut_off: 0 }]);
    expect(logged.data!.every((r) => r.finished_at)).toBe(true);
  }, 60_000);

  it("prunes history past 30 days, keeping the newest run and the pairs whose merge was undone", async () => {
    const [u, v] = ids;
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const run = (user_id: string, days: number) => ({ user_id, ran_at: ago(days), plan: {}, undo: {}, report: {} });
    const filed = (user_id: string, days: number) => ({ user_id, ran_at: ago(days), plan: {}, undo: {} });
    const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];
    const merge = (days: number, answer: string | null) => ({ user_id: u, into_id: a, from_id: b, into_title: "a", from_title: "b", added: "the text", merged_at: ago(days), answer });
    for (const seeded of [
      await admin.from("librarian_runs").insert([run(u, 40), run(u, 35), run(v, 40), run(v, 0)]),
      await admin.from("filing_runs").insert([filed(u, 40), filed(u, 35)]),
      await admin.from("notes").insert([{ id: a, user_id: u, body: "a" }, { id: b, user_id: u, body: "b" }]),
      await admin.from("note_merges").insert([merge(40, "keep"), merge(40, null), merge(40, "undo"), merge(1, null)]),
    ]) expect(seeded.error).toBeNull();

    expect(await pruneHistory(admin, u, new Date())).toEqual({ tidy_runs: 1, filing_runs: 1, night_runs: 0, merges: 2 });
    expect(await pruneHistory(admin, v, new Date())).toEqual({ tidy_runs: 1, filing_runs: 0, night_runs: 0, merges: 0 });
    const days = (iso: string) => Math.round((Date.now() - Date.parse(iso)) / 86_400_000);
    const tidies = await admin.from("librarian_runs").select("user_id, ran_at").in("user_id", [u, v]);
    expect(tidies.data!.map((r) => `${r.user_id === u ? "u" : "v"}${days(r.ran_at)}`).sort()).toEqual(["u35", "v0"]);   // an old newest run stays
    const merges = await admin.from("note_merges").select("answer, added, merged_at").eq("user_id", u).order("merged_at");
    expect(merges.data!.map((m) => [m.answer, m.added])).toEqual([["undo", ""], [null, "the text"]]);
  }, 60_000);
});
