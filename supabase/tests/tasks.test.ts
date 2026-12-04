// The task functions (create_task, update_task, reorder_tasks) and the merge fix, against the real project DB,
// signed in as the owner (the functions use auth.uid()). Everything it makes is named "zz…" and deleted after.
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";
import { signInAsOwner } from "./sign-in";
import { localDay } from "@/lib/time";

try { process.loadEnvFile(".env"); } catch { /* no .env: suite is skipped */ }
const hasDb = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);

describe.skipIf(!hasDb)("tasks", () => {
  const admin = hasDb ? createAdminClient() : (null as never);
  const owner = hasDb
    ? createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
    : (null as never);
  let userId = "";
  let list = "";
  const items: string[] = [];
  const projects: string[] = [];

  beforeAll(async () => {
    userId = await getOwnerId(admin);
    await signInAsOwner(admin, owner);
    const { data } = await admin.from("projects").insert({ user_id: userId, name: "zz tasks test list" }).select("id").single();
    list = data!.id;
    projects.push(list);
  });
  afterAll(async () => {
    // Only this file's list: a "zz %" title sweep also deleted other test files' items while they ran in parallel.
    const all = (await admin.from("items").select("id").eq("project_id", list)).data?.map((i) => i.id) ?? [];
    await admin.from("events").delete().in("item_id", all);
    await admin.from("items").delete().in("parent_id", all);
    await admin.from("items").delete().in("id", all);
    await admin.from("time_sessions").delete().eq("user_id", userId).eq("description", "zz merge test");
    await admin.from("projects").delete().in("id", projects);
  });

  const create = async (p: Record<string, unknown>) => {
    const { data, error } = await owner.rpc("create_task", { p: { project_id: list, ...p } });
    if (error) throw error;
    items.push(data.id);
    return data as { id: string; position: number; due_date: string | null };
  };
  const update = async (id: string, p: Record<string, unknown>) => {
    const { data, error } = await owner.rpc("update_task", { p_item: id, p });
    if (error) throw error;
    return data;
  };
  const events = async (id: string) =>
    ((await admin.from("events").select("type, meta").eq("item_id", id).order("created_at")).data ?? []).map((e) => e.type);

  it("adds a task at the top of its list and logs it as created", async () => {
    const first = await create({ title: "zz first" });
    const second = await create({ title: "zz second" });
    expect(second.position).toBeLessThan(first.position);
    expect(await events(first.id)).toEqual(["created"]);
  });

  it("counts a later date as a push and an earlier one quietly", async () => {
    const t = await create({ title: "zz push", due_date: "2000-01-03" });
    const later = await update(t.id, { due_date: "2000-01-05" });
    expect([later.times_pushed, later.first_due_date]).toEqual([1, "2000-01-03"]);
    const earlier = await update(t.id, { due_date: "2000-01-04" });
    expect(earlier.times_pushed).toBe(1);
    const { data: pushed } = await admin.from("events").select("meta").eq("item_id", t.id).eq("type", "pushed").single();
    expect(pushed?.meta).toEqual({ from: "2000-01-03", to: "2000-01-05" });
  });

  it("a decision marks the pushes it was made at, after the move it makes", async () => {
    const t = await create({ title: "zz decided", due_date: "2000-01-03" });
    for (const day of ["2000-01-04", "2000-01-05", "2000-01-06"]) await update(t.id, { due_date: day });
    const decided = await update(t.id, { due_date: "2000-01-10", decided: true });
    expect([decided.times_pushed, decided.decided_pushes]).toEqual([4, 4]);
    const plain = await update(t.id, { due_date: "2000-01-11" });
    expect([plain.times_pushed, plain.decided_pushes]).toEqual([5, 4]);
  });

  it("ticks open subtasks with their parent, and an untick the same day takes the tick back", async () => {
    const parent = await create({ title: "zz parent" });
    const sub = await create({ title: "zz sub", parent_id: parent.id });
    await update(parent.id, { status: "done" });
    const { data: s } = await admin.from("items").select("status").eq("id", sub.id).single();
    expect(s?.status).toBe("done");
    expect(await events(parent.id)).toEqual(["created", "done"]);
    await update(parent.id, { status: "open" });
    expect(await events(parent.id)).toEqual(["created"]);
  });

  it("a repeating task comes back with its next date, never in the past", async () => {
    const t = await create({ title: "zz daily", due_date: "2000-01-01", repeat: { every: 1, unit: "day" } });
    await update(t.id, { status: "done" });
    const { data } = await admin.from("items").select("due_date, status").eq("user_id", userId).eq("title", "zz daily").eq("status", "open");
    expect(data).toEqual([{ due_date: localDay(), status: "open" }]);
  });

  it("delete is a drop, and Undo brings it back without a trace in the ledger", async () => {
    const t = await create({ title: "zz delete me" });
    await update(t.id, { status: "dropped" });
    expect(await events(t.id)).toEqual(["created", "dropped"]);
    const back = await update(t.id, { status: "restore" });
    expect(back.status).toBe("open");
    expect(await events(t.id)).toEqual(["created"]);
  });

  it("saves 'my order' in one call", async () => {
    const [a, b] = [await create({ title: "zz order a" }), await create({ title: "zz order b" })];
    expect((await owner.rpc("reorder_tasks", { p_ids: [a.id, b.id] })).error).toBeNull();
    const { data } = await admin.from("items").select("id, position").in("id", [a.id, b.id]).order("position");
    expect(data?.map((r) => r.id)).toEqual([a.id, b.id]);
  });

  it("merging projects moves their time sessions too", async () => {
    const { data: dup } = await admin.from("projects").insert({ user_id: userId, name: "zz tasks dup" }).select("id").single();
    projects.push(dup!.id);
    const { data: s } = await admin.from("time_sessions").insert({
      user_id: userId, project_id: dup!.id, description: "zz merge test",
      started_at: "2000-01-01T10:00:00Z", ended_at: "2000-01-01T11:00:00Z",
    }).select("id").single();
    const m = await admin.rpc("merge_projects", { p_from: dup!.id, p_into: list });
    expect(m.data).toMatchObject({ sessions: 1 });
    const { data: moved } = await admin.from("time_sessions").select("project_id").eq("id", s!.id).single();
    expect(moved?.project_id).toBe(list);
  });

  it("signed-out visitors can't create tasks", async () => {
    const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
    expect((await anon.rpc("create_task", { p: { title: "zz anon" } })).error).not.toBeNull();
  });
});
