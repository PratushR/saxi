// The task functions (create_task, update_task, reorder_tasks) and the merge fix, against the real project DB,
// signed in as the owner (the functions use auth.uid()). Everything it makes is named "zz…" and deleted after.
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";
import { signInAsOwner } from "./sign-in";
import { dayOfWeek } from "@/lib/time";

try { process.loadEnvFile(".env"); } catch { /* no .env: suite is skipped */ }
const hasDb = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);

describe.skipIf(!hasDb)("tasks", { timeout: 30_000 }, () => {
  const admin = hasDb ? createAdminClient() : (null as never);
  const owner = hasDb
    ? createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
    : (null as never);
  let userId = "";
  let list = "";
  const items: string[] = [];
  const projects: string[] = [];
  const entries: string[] = [];

  beforeAll(async () => {
    userId = await getOwnerId(admin);
    await signInAsOwner(admin, owner);
    const { data } = await admin.from("projects").insert({ user_id: userId, name: "zz tasks test list" }).select("id").single();
    list = data!.id;
    projects.push(list);
  });
  afterAll(async () => {
    // Only this file's lists: a "zz %" title sweep also deleted other test files' items while they ran in parallel.
    const all = (await admin.from("items").select("id").in("project_id", projects)).data?.map((i) => i.id) ?? [];
    await admin.from("events").delete().in("item_id", all);
    await admin.from("items").delete().in("parent_id", all);
    await admin.from("items").delete().in("id", all);
    await admin.from("entries").delete().in("id", entries);
    await admin.from("time_sessions").delete().eq("user_id", userId).in("description", ["zz merge test", "zz untick test"]);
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
    await create({ title: "zz sub", parent_id: parent.id });
    const before = await create({ title: "zz sub done before", parent_id: parent.id });
    const statuses = async () => (await admin.from("items").select("status").eq("parent_id", parent.id).order("title")).data?.map((s) => s.status);
    await update(before.id, { status: "done" });
    expect(await statuses()).toEqual(["open", "done"]);
    await update(parent.id, { status: "done" });
    expect(await statuses()).toEqual(["done", "done"]);
    expect(await events(parent.id)).toEqual(["created", "done"]);
    await update(parent.id, { status: "open" });
    expect(await statuses()).toEqual(["open", "done"]);                      // the step done before it stays done
    expect(await events(parent.id)).toEqual(["created"]);
  });

  it("a repeating task comes back with its next date, never in the past", async () => {
    const t = await create({ title: "zz daily", due_date: "2000-01-01", repeat: { every: 1, unit: "day" } });
    await update(t.id, { status: "done" });
    const { data } = await admin.from("items").select("due_date, status").eq("user_id", userId).eq("title", "zz daily").eq("status", "open");
    expect(data).toEqual([{ due_date: (await admin.rpc("user_today", { p_user: userId })).data, status: "open" }]);   // their own day: a new database's owner lives in UTC
  });

  const weekly = { due_date: "2000-01-07", repeat: { every: 1, unit: "week" } };
  const open = async (title: string, projectId = list) =>
    ((await admin.from("items").select("id").eq("project_id", projectId).eq("title", title).eq("status", "open")).data ?? []).map((i) => i.id as string);

  it("an untick takes back the copy its tick made, so Undo never leaves two; the copy stays where they put its task", async () => {
    const t = await create({ title: "zz untick", ...weekly });
    await admin.from("items").update({ project_by_him: true }).eq("id", t.id);
    await update(t.id, { status: "done" });
    const [copy, ...more] = await open("zz untick");
    expect(more).toEqual([]);
    expect((await admin.from("items").select("project_by_him").eq("id", copy).single()).data?.project_by_him).toBe(true);
    await update(t.id, { status: "open" });
    expect(await open("zz untick")).toEqual([t.id]);
  });

  it("an untick leaves a copy that is theirs by now, and a task with the same words they made themselves", async () => {
    const changes: Record<string, (copy: string) => PromiseLike<unknown>> = {
      renamed: (id) => admin.from("items").update({ title: "zz untick, new name" }).eq("id", id),     // as the nightly filing does
      "in its details": (id) => admin.from("items").update({ notes: "zz points" }).eq("id", id),
      "in its repeat": (id) => admin.from("items").update({ repeat: { every: 2, unit: "week" } }).eq("id", id),
      touched: (id) => update(id, { starred: true }),
      "given a step": (id) => create({ title: "zz untick, step", parent_id: id }),
      picked: (id) => admin.from("focus").insert({ user_id: userId, day: "2000-02-20", rank: 1, item_id: id }).throwOnError(),   // no other file picks for this day
      timed: (id) => admin.from("time_sessions").insert({
        user_id: userId, item_id: id, description: "zz untick test", started_at: "2000-01-01T12:00:00Z", ended_at: "2000-01-01T13:00:00Z",
      }),
    };
    for (const [how, change] of Object.entries(changes)) {
      const title = `zz untick ${how}`;
      const alike = await create({ title, ...weekly });
      const t = await create({ title, ...weekly });
      await update(t.id, { status: "done" });
      const copy = (await open(title)).find((id) => id !== alike.id)!;
      await change(copy);
      await update(t.id, { status: "open" });
      const { data } = await admin.from("items").select("status").in("id", [alike.id, t.id, copy]);
      expect(data?.map((i) => i.status), how).toEqual(["open", "open", "open"]);
    }
  });

  it("an untick takes back one copy at most, and only from its own list", async () => {
    const { data: twin } = await admin.from("projects").insert({ user_id: userId, name: "zz tasks twin list" }).select("id").single();
    projects.push(twin!.id);
    const title = "zz untick twin";
    const a = await create({ title, ...weekly });
    const [b, c] = [await create({ title, ...weekly, project_id: twin!.id }), await create({ title, ...weekly, project_id: twin!.id })];
    // One debrief finishes all three, so their copies are made at the same moment. Signed in, as the app applies it.
    const { data: entry } = await admin.from("entries").insert({
      user_id: userId, kind: "quick", source: "text", transcript: "test", status: "needs_review", entry_day: "2000-01-01",
    }).select("id").single();
    entries.push(entry!.id);
    const ops = [a, b, c].map((t) => ({ op: "complete_item", item_id: t.id }));
    expect((await owner.rpc("apply_extraction", { p_entry_id: entry!.id, p_ops: ops })).error).toBeNull();

    await update((await open(title))[0], { starred: true });                 // a's copy is theirs now
    await update(a.id, { status: "open" });
    expect(await open(title)).toHaveLength(2);
    expect(await open(title, twin!.id)).toHaveLength(2);                     // b's and c's copies aren't a's to take back
    await update(b.id, { status: "open" });
    const there = await open(title, twin!.id);
    expect(there).toContain(b.id);
    expect(there).toHaveLength(2);                                           // one of the two went, not both
  });

  it("of two alike on different weekdays an untick takes back its own copy, also when a debrief finished both", async () => {
    for (const [name, which] of [["zz gym", 0], ["zz gym, the other", 1]] as const) {
      const two = [await create({ title: name, ...weekly, due_date: "2000-01-03" }), await create({ title: name, ...weekly, due_date: "2000-01-06" })];   // Monday, Thursday
      const { data: entry } = await admin.from("entries").insert({
        user_id: userId, kind: "quick", source: "text", transcript: "test", status: "needs_review", entry_day: "2000-01-01",
      }).select("id").single();
      entries.push(entry!.id);
      const ops = two.map((t) => ({ op: "complete_item", item_id: t.id }));
      expect((await owner.rpc("apply_extraction", { p_entry_id: entry!.id, p_ops: ops })).error).toBeNull();
      await update(two[which].id, { status: "open" });
      const { data } = await admin.from("items").select("id, due_date").eq("project_id", list).eq("title", name).eq("status", "open");
      expect(data!.map((i) => i.id)).toContain(two[which].id);
      expect(data!.map((i) => dayOfWeek(i.due_date)).sort()).toEqual([1, 4]);
    }
  });

  it("a waiting debrief that names the copy an untick took back still goes through", async () => {
    const t = await create({ title: "zz untick, named", ...weekly });
    await update(t.id, { status: "done" });
    const [copy] = await open("zz untick, named");
    const { data: entry } = await admin.from("entries").insert({
      user_id: userId, kind: "quick", source: "text", transcript: "test", status: "needs_review", entry_day: "2000-01-01",
    }).select("id").single();
    entries.push(entry!.id);
    await update(t.id, { status: "open" });
    const ops = [{ op: "reschedule_item", item_id: copy, due_date: "2000-03-01" }];
    expect((await owner.rpc("apply_extraction", { p_entry_id: entry!.id, p_ops: ops })).error).toBeNull();
    expect(await open("zz untick, named")).toEqual([t.id]);
  });

  it("delete is a drop, and Undo brings it back without a trace in the ledger", async () => {
    const t = await create({ title: "zz delete me" });
    await update(t.id, { status: "dropped" });
    expect(await events(t.id)).toEqual(["created", "dropped"]);
    const back = await update(t.id, { status: "restore" });
    expect(back.status).toBe("open");
    expect(await events(t.id)).toEqual(["created"]);
  });

  it("the steps that went with a deleted task come back with it; one deleted before stays deleted, one done stays done", async () => {
    const parent = await create({ title: "zz delete with steps" });
    const [a, b, c] = [await create({ title: "zz step a", parent_id: parent.id }), await create({ title: "zz step b", parent_id: parent.id }), await create({ title: "zz step c", parent_id: parent.id })];
    await update(b.id, { status: "dropped" });
    await update(c.id, { status: "done" });
    const statuses = async () => (await admin.from("items").select("status").in("id", [a.id, b.id, c.id]).order("title")).data?.map((s) => s.status);
    await update(parent.id, { status: "dropped" });
    expect(await statuses()).toEqual(["dropped", "dropped", "done"]);
    await update(parent.id, { status: "restore" });
    expect(await statuses()).toEqual(["open", "dropped", "done"]);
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
