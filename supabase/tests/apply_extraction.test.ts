// Runs apply_extraction against the real project DB as the owner, on the year-2000 days so it
// never touches real focus picks, then deletes everything it created. Skipped without .env keys.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";

try { process.loadEnvFile(".env"); } catch { /* no .env: suite is skipped */ }
const hasDb = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);

const PROJECT = "zz apply test project";
const TITLE = "zz apply test task";
const DUP = "zz duplicate project";
const NOTE = "zz apply test note";
const op = (o: Record<string, string>) => ({
  op: "", item_id: "", note_id: "", project_id: "", new_project_name: "", kind: "none", title: "", text: "",
  due_date: "", occurred_on: "", committed_to: "", why: "", reopen_if: "", confidence: "high", evidence: "",
  ...o,
});

describe.skipIf(!hasDb)("apply_extraction", () => {
  const admin = hasDb ? createAdminClient() : (null as never);
  let userId = "";
  const entryIds: string[] = [];
  const noteIds: string[] = [];

  const newEntry = async () => {
    const { data, error } = await admin.from("entries").insert({
      user_id: userId, kind: "quick", source: "text", transcript: "test", status: "needs_review", entry_day: "2000-01-01",
    }).select("id").single();
    if (error) throw error;
    entryIds.push(data.id);
    return data.id as string;
  };
  const apply = (id: string, ops: unknown[]) => admin.rpc("apply_extraction", { p_entry_id: id, p_ops: ops });

  beforeAll(async () => { userId = await getOwnerId(admin); });

  afterAll(async () => {
    if (!userId) return;
    const { data: items } = await admin.from("items").select("id").in("created_from_entry", entryIds);
    const itemIds = (items ?? []).map((i) => i.id);
    await admin.from("focus").delete().in("item_id", itemIds);
    await admin.from("events").delete().in("entry_id", entryIds);
    await admin.from("items").delete().in("id", itemIds);
    await admin.from("entries").delete().in("id", entryIds);
    await admin.from("projects").delete().eq("user_id", userId).in("name", [PROJECT, DUP]);
    await admin.from("notes").delete().in("id", noteIds);                // their versions go with them
  });

  it("files into notes: a new note, text added to a note and to a Markdown checklist, the old text kept as a version", async () => {
    const plain = crypto.randomUUID(), list = crypto.randomUUID();
    const minuteAgo = new Date(Date.now() - 60_000).toISOString();     // too recent for the 10-minute rule
    noteIds.push(plain, list);
    const seeded = await admin.from("notes").insert([
      { id: plain, user_id: userId, title: NOTE, body: "first line\n", updated_at: minuteAgo },
      { id: list, user_id: userId, title: `${NOTE} list`, body: "Groceries\n\n- [x] milk\n", updated_at: minuteAgo },
    ], { defaultToNull: false });
    expect(seeded.error).toBeNull();

    const id = await newEntry();
    const r = await apply(id, [
      op({ op: "create_note", title: `${NOTE} new`, text: "hello" }),
      op({ op: "append_to_note", note_id: plain, title: NOTE, text: "second line" }),
      op({ op: "append_to_note", note_id: list, text: "- eggs\n2. oat milk\n[ ] bread\n\n" }),
      op({ op: "append_to_note", note_id: crypto.randomUUID(), title: `${NOTE} gone`, text: "kept anyway" }),
    ]);
    expect(r.error).toBeNull();
    expect(r.data).toEqual({ applied: 4 });

    const { data: events } = await admin.from("events").select("type, text, meta").eq("entry_id", id);
    noteIds.push(...(events ?? []).map((e) => e.meta.note_id as string));
    expect(events?.map((e) => e.type)).toEqual(["note", "note", "note", "note"]);
    expect(events?.map((e) => e.text).sort()).toEqual([`Added to ${NOTE}`, `Added to ${NOTE} list`, `${NOTE} gone`, `${NOTE} new`]);

    const { data: notes } = await admin.from("notes").select("id, title, body, updated_at").in("id", noteIds);
    const byTitle = new Map((notes ?? []).map((n) => [n.title, n]));
    expect(byTitle.get(NOTE)?.body).toBe("first line\n\nsecond line");
    expect(Date.parse(byTitle.get(NOTE)!.updated_at)).toBeGreaterThan(Date.parse(minuteAgo));
    expect(byTitle.get(`${NOTE} list`)?.body).toBe("Groceries\n\n- [x] milk\n- [ ] eggs\n- [ ] oat milk\n- [ ] bread");
    expect(byTitle.get(`${NOTE} new`)?.body).toBe("hello");
    expect(byTitle.get(`${NOTE} gone`)?.body).toBe("kept anyway");   // target gone since the review: a new note

    const { data: versions } = await admin.from("note_versions").select("note_id, body").in("note_id", [plain, list]);
    expect(versions).toHaveLength(2);
    expect(versions?.find((v) => v.note_id === plain)?.body).toBe("first line\n");
    expect(versions?.find((v) => v.note_id === list)?.body).toBe("Groceries\n\n- [x] milk\n");

    // The "always keep a version" switch ends with apply's transaction: a quick edit afterwards keeps none.
    await admin.from("notes").update({ body: "edited", updated_at: new Date().toISOString() }).eq("id", plain);
    const { count } = await admin.from("note_versions").select("id", { count: "exact", head: true }).eq("note_id", plain);
    expect(count).toBe(1);
  });

  it("creates a project, a task in it, and links a same-batch plan_today pick", async () => {
    const id = await newEntry();
    const { data, error } = await apply(id, [
      op({ op: "create_project", new_project_name: PROJECT }),
      op({ op: "create_item", new_project_name: PROJECT, kind: "task", title: TITLE, due_date: "2000-01-03" }),
      op({ op: "plan_today", title: TITLE, occurred_on: "2000-01-02" }),
      op({ op: "log_done", text: "zz receipt" }),
    ]);
    expect(error).toBeNull();
    expect(data).toEqual({ applied: 4 });

    const { data: item } = await admin.from("items").select("id, project_id, due_date, first_due_date").eq("created_from_entry", id).single();
    expect(item?.due_date).toBe("2000-01-03");
    expect(item?.project_id).toBeTruthy();
    const { data: focus } = await admin.from("focus").select("rank, item_id").eq("user_id", userId).eq("day", "2000-01-02");
    expect(focus).toEqual([{ rank: 1, item_id: item!.id }]);
    const { data: events } = await admin.from("events").select("type").eq("entry_id", id).order("type");
    expect(events?.map((e) => e.type)).toEqual(["created", "done"]);
  });

  const projectId = async (name: string) =>
    (await admin.from("projects").select("id").eq("user_id", userId).eq("name", name).single()).data!.id as string;

  it("learns a heard name as an alias when an op points at an existing project", async () => {
    const pid = await projectId(PROJECT);
    const id = await newEntry();
    const r = await apply(id, [op({ op: "log_done", project_id: pid, new_project_name: "zz heard alias", text: "zz alias" })]);
    expect(r.error).toBeNull();
    const { data } = await admin.from("projects").select("aliases").eq("id", pid).single();
    expect(data?.aliases).toContain("zz heard alias");
  });

  it("merges a duplicate project: events move, its name becomes an alias, the duplicate is gone", async () => {
    const keep = await projectId(PROJECT);
    const { data: dup } = await admin.from("projects").insert({ user_id: userId, name: DUP }).select("id").single();
    const id = await newEntry();
    expect((await apply(id, [op({ op: "log_done", project_id: dup!.id, text: "zz on the duplicate" })])).error).toBeNull();

    const m = await admin.rpc("merge_projects", { p_from: dup!.id, p_into: keep });
    expect(m.error).toBeNull();
    expect(m.data).toMatchObject({ events: 1, items: 0 });
    const { data: ev } = await admin.from("events").select("project_id").eq("entry_id", id).single();
    expect(ev?.project_id).toBe(keep);
    const { count } = await admin.from("projects").select("id", { count: "exact", head: true }).eq("id", dup!.id);
    expect(count).toBe(0);
    const { data: kept } = await admin.from("projects").select("aliases").eq("id", keep).single();
    expect(kept?.aliases).toContain(DUP);
  });

  it("never claims or applies an archived entry", async () => {
    const id = await newEntry();
    await admin.from("entries").update({ status: "archived", archived_at: new Date().toISOString() }).eq("id", id);
    const claim = await admin.rpc("claim_entry", { p_entry_id: id });
    expect(claim.data).toEqual([]);
    const applied = await apply(id, [op({ op: "log_done", text: "zz should not land" })]);
    expect(applied.error?.code).toBe("PT409");
    const { count } = await admin.from("events").select("id", { count: "exact", head: true }).eq("entry_id", id);
    expect(count).toBe(0);
  });

  it("counts a later due date as a push, then refuses a second apply", async () => {
    const { data: item } = await admin.from("items").select("id").in("created_from_entry", entryIds).single();
    const id = await newEntry();
    const ops = [op({ op: "reschedule_item", item_id: item!.id, due_date: "2000-01-05" })];
    expect((await apply(id, ops)).error).toBeNull();

    const { data: moved } = await admin.from("items").select("due_date, first_due_date, times_pushed").eq("id", item!.id).single();
    expect(moved).toEqual({ due_date: "2000-01-05", first_due_date: "2000-01-03", times_pushed: 1 });
    const { data: pushed } = await admin.from("events").select("meta").eq("entry_id", id).eq("type", "pushed").single();
    expect(pushed?.meta).toEqual({ from: "2000-01-03", to: "2000-01-05" });

    const again = await apply(id, ops);
    expect(again.error?.code).toBe("PT409");
    const { data: after } = await admin.from("items").select("times_pushed").eq("id", item!.id).single();
    expect(after?.times_pushed).toBe(1);
  });
});
