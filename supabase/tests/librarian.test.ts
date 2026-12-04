// The librarian's database guarantees (docs/NOTES_PLAN.md step 1), against the real project DB. Plans run through
// the service role, as tools/notes-apply.ts does; Undo and Change topic run signed in as the owner, as the app does.
// Cleans up only what it made: its notes (by id), "zz librarian …" topics and its runs. Skipped without .env keys.
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";
import { signInAsOwner } from "./sign-in";

try { process.loadEnvFile(".env"); } catch { /* no .env: suite is skipped */ }
const hasDb = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
const TEXT = "zz librarian test";
const TOPIC = "zz librarian";

describe.skipIf(!hasDb)("librarian", () => {
  const admin = hasDb ? createAdminClient() : (null as never);
  const owner = hasDb
    ? createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
    : (null as never);
  let userId = "";
  const noteIds: string[] = [];
  const runIds: string[] = [];

  beforeAll(async () => {
    userId = await getOwnerId(admin);
    await signInAsOwner(admin, owner);
  });
  afterAll(async () => {
    if (!userId) return;
    await admin.from("librarian_runs").delete().in("id", runIds);
    await admin.from("notes").delete().in("id", noteIds);               // their meta and versions go with them
    await admin.from("note_topics").delete().eq("user_id", userId).ilike("name", `${TOPIC}%`);
  });

  const note = async (fields: { title?: string; body?: string } = {}) => {
    const id = crypto.randomUUID();
    noteIds.push(id);
    const { error } = await admin.from("notes").insert(
      { id, user_id: userId, title: "", body: TEXT, updated_at: new Date(Date.now() - 60_000).toISOString(), ...fields },
      { defaultToNull: false },
    );
    if (error) throw error;
    return id;
  };
  const apply = async (ops: unknown[]) => {
    const { data, error } = await admin.rpc("apply_librarian_plan", { p_user: userId, p_plan: { meta: { workflow: "test", model: "test" }, ops } });
    if (error) throw error;
    runIds.push(data.run_id);
    return data as { run_id: string; counts: Record<string, number> };
  };
  const meta = async (id: string) => (await admin.from("note_meta").select("*").eq("note_id", id).single()).data;
  const row = async (id: string) => (await admin.from("notes").select("*").eq("id", id).single()).data;
  const topicName = () => `${TOPIC} ${crypto.randomUUID().slice(0, 8)}`;

  it("titles only a note that has no title of its own", async () => {
    const a = await note(), b = await note({ title: "Mine" });
    const { counts } = await apply([{ op: "title", note_id: a, title: "Lib A" }, { op: "title", note_id: b, title: "Lib B" }]);
    expect(counts).toMatchObject({ titled: 1, kept_your_title: 1 });
    expect((await meta(a)).title).toBe("Lib A");
    expect((await meta(b)).title).toBe("");
    expect((await row(b)).title).toBe("Mine");
  });

  it("links both ways, once", async () => {
    const a = await note(), b = await note();
    await apply([{ op: "link", a, b }, { op: "link", a: b, b: a }]);
    expect((await meta(a)).related).toEqual([b]);
    expect((await meta(b)).related).toEqual([a]);
  });

  it("files into a topic made in the same plan, reuses it by name, and leaves a topic he set alone", async () => {
    const a = await note(), b = await note();
    const mine = topicName(), lib = topicName();
    const first = await apply([{ op: "topic", ref: "m", name: mine }, { op: "file", note_id: b, topic: "m" }]);
    expect(first.counts.topics_created).toBe(1);
    const mineId = (await meta(b)).topic_id;
    expect((await owner.rpc("set_note_topic", { p_note: b, p_topic: mineId })).error).toBeNull();

    // Topics run first, so `file` can come before the topic it names.
    const { counts } = await apply([
      { op: "file", note_id: a, topic: "t" }, { op: "file", note_id: b, topic: "t" },
      { op: "topic", ref: "t", name: lib, summary: "- settled: x" },
      { op: "topic", ref: "again", name: mine.toUpperCase() },
    ]);
    expect(counts).toMatchObject({ filed: 1, kept_your_topic: 1, topics_created: 1, topics_changed: 1, summaries: 1 });
    const libTopic = (await admin.from("note_topics").select("id, summary, summary_at").eq("user_id", userId).eq("name", lib).single()).data!;
    expect((await meta(a)).topic_id).toBe(libTopic.id);
    expect(libTopic.summary_at).not.toBeNull();
    expect(await meta(b)).toMatchObject({ topic_id: mineId, topic_by: "you" });
    expect((await admin.from("note_topics").select("name").eq("id", mineId).single()).data!.name).toBe(mine);   // reuse isn't a rename
  });

  it("merges every word into one note, keeps the old text as a version, trashes the copy and moves its links", async () => {
    const into = await note({ body: "first line\n" }), from = await note({ title: "Copy title", body: "second line" }), other = await note();
    await apply([{ op: "link", a: from, b: other }]);
    const { counts } = await apply([{ op: "merge", into, from }]);
    expect(counts.merged).toBe(1);
    expect((await row(into)).body).toBe("first line\n\nCopy title\nsecond line");
    expect((await row(from)).trashed_at).not.toBeNull();
    const versions = (await admin.from("note_versions").select("body").eq("note_id", into)).data ?? [];
    expect(versions.map((v) => v.body)).toEqual(["first line\n"]);
    expect((await meta(into)).related).toEqual([other]);
    expect((await meta(other)).related).toEqual([from, into]);
  });

  it("unfiles a note back to Other notes, but not one whose topic he picked", async () => {
    const a = await note(), b = await note();
    await apply([{ op: "topic", ref: "t", name: topicName() }, { op: "file", note_id: a, topic: "t" }, { op: "file", note_id: b, topic: "t" }]);
    expect((await owner.rpc("set_note_topic", { p_note: b, p_topic: (await meta(b)).topic_id })).error).toBeNull();
    const { counts } = await apply([{ op: "unfile", note_id: a }, { op: "unfile", note_id: b }]);
    expect(counts.unfiled).toBe(1);
    expect(await meta(a)).toMatchObject({ topic_id: null, filed_at: null });
    expect((await meta(b)).topic_id).not.toBeNull();
  });

  it("marks notes as read at their current edit", async () => {
    const a = await note();
    await apply([{ op: "seen", note_ids: [a] }]);
    expect(Date.parse((await meta(a)).seen_at)).toBe(Date.parse((await row(a)).updated_at));
  });

  it("undoes a whole tidy from the app, newest first", { timeout: 30_000 }, async () => {
    const into = await note({ body: "keep me" }), from = await note({ body: "and me" }), lone = await note();
    const existing = topicName();
    const before = await apply([{ op: "topic", ref: "e", name: existing, summary: "old summary" }, { op: "title", note_id: lone, title: "Old" }]);
    const topicId = (await admin.from("note_topics").select("id").eq("user_id", userId).eq("name", existing).single()).data!.id;
    const newName = topicName();

    const run = await apply([
      { op: "topic", ref: "n", name: newName, summary: "new" },
      { op: "topic", ref: "e", id: topicId, name: `${existing} renamed`, summary: "rewritten" },
      { op: "title", note_id: into, title: "Lib title" }, { op: "title", note_id: lone, title: "New" },
      { op: "file", note_id: into, topic: "n" }, { op: "link", a: into, b: lone },
      { op: "merge", into, from }, { op: "archive", note_id: lone }, { op: "seen", note_ids: [into, lone] },
    ]);
    // An older tidy waits for the newer one.
    expect((await owner.rpc("undo_librarian_run", { p_run: before.run_id })).error?.message).toMatch(/newer tidy first/);

    const undo = await owner.rpc("undo_librarian_run", { p_run: run.run_id });
    expect(undo.error).toBeNull();
    expect((await row(into)).body).toBe("keep me");
    expect(await row(from)).toMatchObject({ body: "and me", trashed_at: null });
    expect((await row(lone)).archived).toBe(false);
    expect(await meta(into)).toBeNull();                                // made by the tidy, so gone again
    expect(await meta(lone)).toMatchObject({ title: "Old", related: [], seen_at: null });
    expect((await admin.from("note_topics").select("id").eq("name", newName)).data).toEqual([]);
    expect((await admin.from("note_topics").select("name, summary").eq("id", topicId).single()).data)
      .toEqual({ name: existing, summary: "old summary" });
    const versions = (await admin.from("note_versions").select("body").eq("note_id", into)).data ?? [];
    expect(versions.map((v) => v.body)).toContain("keep me\n\nand me");  // the merged text it replaced
    expect((await owner.rpc("undo_librarian_run", { p_run: run.run_id })).error?.message).toMatch(/already undone/);
  });

  it("is written only through the functions, and invisible to signed-out visitors", async () => {
    const a = await note();
    expect((await owner.rpc("apply_librarian_plan", { p_user: userId, p_plan: { ops: [] } })).error).not.toBeNull();
    expect((await owner.from("note_meta").insert({ note_id: a, user_id: userId, title: "forged" })).error).not.toBeNull();
    expect((await owner.from("note_topics").insert({ user_id: userId, name: `${TOPIC} forged` })).error).not.toBeNull();
    const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
    for (const t of ["note_meta", "note_topics", "librarian_runs"]) expect((await anon.from(t).select("*").limit(1)).data ?? []).toEqual([]);
    expect((await anon.rpc("undo_librarian_run", { p_run: crypto.randomUUID() })).error).not.toBeNull();
  });
});
