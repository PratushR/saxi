// Runs apply_extraction against the real project DB as the owner, on days of the year 2000 (2099 for a later day) so
// it never touches real focus picks, then deletes everything it created. Skipped without .env keys.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";
import { addDays, dayOfWeek } from "@/lib/time";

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

describe.skipIf(!hasDb)("apply_extraction", { timeout: 30_000 }, () => {
  const admin = hasDb ? createAdminClient() : (null as never);
  let userId = "";
  const entryIds: string[] = [];
  const noteIds: string[] = [];
  const strangers: string[] = [];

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
    for (const id of strangers) await admin.auth.admin.deleteUser(id);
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

  // Picks, done and dropped (20261223150000). Every task below carries one of this file's entries, so afterAll finds it.
  const task = async (title: string, fields: Record<string, unknown> = {}) => {
    const { data, error } = await admin.from("items")
      .insert({ user_id: userId, title, source: "manual", created_from_entry: entryIds[0] ?? (await newEntry()), ...fields })
      .select("id").single();
    if (error) throw error;
    return data.id as string;
  };
  const run = async (...ops: Record<string, string>[]) => {
    const id = await newEntry();
    expect((await apply(id, ops.map(op))).error).toBeNull();
    return id;
  };
  const pick = (item_id: string, occurred_on: string) => ({ op: "plan_today", item_id, occurred_on });
  const row = async (id: string) => (await admin.from("items").select("*").eq("id", id).single()).data!;
  const picks = async (day: string) =>
    ((await admin.from("focus").select("rank, item_id").eq("user_id", userId).eq("day", day).order("rank")).data ?? []).map((p) => [p.rank, p.item_id]);
  const logged = async (entry: string) =>
    (await admin.from("events").select("type, text, occurred_on, occurred_at, meta").eq("entry_id", entry)).data;
  // A throwaway person, for what can only be tried on a real today: the owner's own picks are never touched.
  const someone = async (timezone = "Asia/Kolkata") => {
    const made = await admin.auth.admin.createUser({ email: `zz-apply-${crypto.randomUUID().slice(0, 8)}@example.com`, email_confirm: true });
    if (made.error) throw made.error;
    const user_id = made.data.user.id;
    strangers.push(user_id);
    await admin.from("settings").update({ timezone }).eq("user_id", user_id);
    const today = (await admin.rpc("user_today", { p_user: user_id })).data as string;
    return {
      today,
      task: (title: string, fields: Record<string, unknown> = {}) => task(title, { user_id, created_from_entry: null, ...fields }),
      run: async (...ops: Record<string, string>[]) => {
        const { data } = await admin.from("entries").insert({ user_id, kind: "quick", source: "text", transcript: "test", status: "needs_review", entry_day: today }).select("id").single();
        expect((await apply(data!.id, ops.map(op))).error).toBeNull();
        return data!.id as string;
      },
      picks: async (day: string) => ((await admin.from("focus").select("rank, item_id").eq("user_id", user_id).eq("day", day).order("rank")).data ?? []).map((p) => [p.rank, p.item_id]),
      open: async (title: string) => (await admin.from("items").select("id, due_date").eq("user_id", user_id).eq("title", title).eq("status", "open").order("due_date")).data ?? [],
    };
  };

  it("a pick for a day up to today joins that day's picks; one already there stays as it is", async () => {
    const day = "2000-02-01";
    const [a, b, c] = [await task("zz pick a"), await task("zz pick b"), await task("zz pick c")];
    await run(pick(a, day), pick(b, day));
    await run(pick(c, day));                                                // one more, in the evening's debrief
    expect(await picks(day)).toEqual([[1, a], [2, b], [3, c]]);
    await admin.from("focus").delete().eq("user_id", userId).eq("day", day).eq("rank", 1);
    await run(pick(b, day), pick(a, day));                                  // b is there; a takes the first free place
    expect(await picks(day)).toEqual([[1, a], [2, b], [3, c]]);
  });

  it("today itself only adds; tomorrow and the day after take the new picks first", async () => {
    const pat = await someone();
    const tomorrow = addDays(pat.today, 1), after = addDays(pat.today, 2);
    const [a, b, c] = [await pat.task("zz a"), await pat.task("zz b"), await pat.task("zz c")];
    await pat.run(pick(a, pat.today), pick(a, tomorrow), pick(a, after));
    await pat.run(pick(b, pat.today), pick(b, tomorrow), pick(c, pat.today), pick(c, after));
    expect(await pat.picks(pat.today)).toEqual([[1, a], [2, b], [3, c]]);
    expect(await pat.picks(tomorrow)).toEqual([[1, b], [2, a]]);
    expect(await pat.picks(after)).toEqual([[1, c], [2, a]]);
  });

  it("whose today it is: the same day only adds in Kiritimati and is a later one in Pago Pago", async () => {
    const [east, west] = [await someone("Pacific/Kiritimati"), await someone("Pacific/Pago_Pago")];   // always a day apart
    for (const [who, first] of [[east, "a"], [west, "b"]] as const) {
      const tasks = { a: await who.task("zz a"), b: await who.task("zz b") };
      await who.run(pick(tasks.a, east.today));
      await who.run(pick(tasks.b, east.today));
      expect((await who.picks(east.today))[0], first).toEqual([1, tasks[first]]);
    }
  });

  it("a pick without a free place today gets today as its date, and later than its old date is a move; a promise, a goal and a repeat keep their later day, and a day that is over gives none", async () => {
    const pat = await someone(), over = addDays(pat.today, -1), next = addDays(pat.today, 5);
    const three = [await pat.task("zz full 1"), await pat.task("zz full 2"), await pat.task("zz full 3")];
    const rest = [
      await pat.task("zz undated"), await pat.task("zz older", { due_date: over }), await pat.task("zz later", { due_date: next }),
      await pat.task("zz promised", { due_date: next, kind: "commitment" }), await pat.task("zz goal", { due_date: next, kind: "goal" }),
      await pat.task("zz every week", { due_date: next, repeat: { every: 1, unit: "week" } }), await pat.task("zz done", { due_date: over, status: "done" }),
    ];
    const days = async () => Promise.all(rest.map(async (id) => { const r = await row(id); return [r.due_date, r.times_pushed]; }));
    for (const day of [over, pat.today]) await pat.run(...three.map((id) => pick(id, day)));
    await pat.run(...rest.map((id) => pick(id, over)));                     // a debrief that waited past its day
    expect(await days()).toEqual([[null, 0], [over, 0], [next, 0], [next, 0], [next, 0], [next, 0], [over, 0]]);
    const entry = await pat.run(...rest.map((id) => pick(id, pat.today)));
    expect(await pat.picks(pat.today)).toEqual(three.map((id, i) => [i + 1, id]));
    expect(await days()).toEqual([[pat.today, 0], [pat.today, 1], [pat.today, 0], [next, 0], [next, 0], [next, 0], [over, 0]]);
    expect(await row(rest[0])).toMatchObject({ first_due_date: pat.today });
    expect(await logged(entry)).toEqual([{
      type: "pushed", text: "zz older", occurred_on: pat.today, occurred_at: expect.any(String), meta: { from: over, to: pat.today },
    }]);
  });

  it("three new picks take a later day: no task is there twice, and a fourth or an old one without a place gets the day as its date", async () => {
    const day = "2099-02-01";
    const [old, a, b] = [await task("zz later, old"), await task("zz later a"), await task("zz later b")];
    const promised = await task("zz later, promised", { kind: "commitment", due_date: "2099-03-01" });
    const [c, d] = [await task("zz later c"), await task("zz later d")];
    await run(pick(old, day), pick(promised, day));
    const entry = await run(pick(a, day), pick(b, day), pick(a, day), pick(c, day), pick(d, day));
    expect(await picks(day)).toEqual([[1, a], [2, b], [3, c]]);
    expect(await row(old)).toMatchObject({ due_date: day, first_due_date: day, times_pushed: 0 });
    expect((await row(promised)).due_date).toBe("2099-03-01");
    expect(await row(d)).toMatchObject({ due_date: day, first_due_date: day, times_pushed: 0 });
    expect(await logged(entry)).toEqual([]);
  });

  it("fewer go first on a later day, and its old picks keep the places left: not one that is done, or given another day", async () => {
    const day = "2099-02-02", other = "2099-02-03";
    const [a, b, c, said] = [await task("zz review 1"), await task("zz review 2"), await task("zz review 3"), await task("zz said tonight")];
    await run(pick(a, day), pick(b, day), pick(c, day));                    // as "Make these Monday's 3" leaves it
    await run(pick(said, day));
    expect(await picks(day)).toEqual([[1, said], [2, a], [3, b]]);
    await run(pick(a, day));                                                // named again: first, and there once
    expect(await picks(day)).toEqual([[1, a], [2, said], [3, b]]);
    await run({ op: "complete_item", item_id: said }, { op: "reschedule_item", item_id: a, due_date: other }, { op: "reschedule_item", item_id: b }, pick(c, day));
    expect(await picks(day)).toEqual([[1, c], [2, b]]);
    await run(pick(a, day), pick(b, other));                                // b is for the day after now
    expect(await picks(day)).toEqual([[1, a], [2, c]]);
  });

  it("a pick named by its title takes the person's own open task: the first started, a step last", async () => {
    const title = "zz same title", early = { started_at: "2000-01-01T10:00:00Z" };
    const other = await admin.auth.admin.createUser({ email: `zz-apply-${crypto.randomUUID().slice(0, 8)}@example.com`, email_confirm: true });
    if (other.error) throw other.error;
    strangers.push(other.data.user.id);
    const theirs = await task(title, { ...early, user_id: other.data.user.id, created_from_entry: null });
    await task(title, { ...early, parent_id: await task("zz same title, parent") });
    await task(title, { ...early, status: "done" });
    const mine = await task("ZZ same title ", { started_at: "2000-01-02T10:00:00Z" });
    await task(title);
    const before = await row(theirs);
    await run({ op: "plan_today", title: " zz Same Title", occurred_on: "2000-02-03" });
    expect(await picks("2000-02-03")).toEqual([[1, mine]]);
    expect(await row(theirs)).toEqual(before);
  });

  it("a pick named by its title never takes another project's task: its own project's comes first, and without one it makes its own", async () => {
    const { data: lists } = await admin.from("projects").insert([PROJECT, DUP].map((name) => ({ user_id: userId, name }))).select("id, name");
    const [mine, theirs] = [PROJECT, DUP].map((name) => lists!.find((l) => l.name === name)!.id as string);
    const title = "zz send the invoice";
    const other = await task(title, { project_id: theirs, started_at: "2000-01-01T10:00:00Z" });
    const entry = await run({ op: "plan_today", title, project_id: mine, occurred_on: "2000-02-09" });
    const { data: made } = await admin.from("items").select("id, project_id").eq("created_from_entry", entry);
    expect(made?.map((i) => i.project_id)).toEqual([mine]);
    await task(title, { started_at: "2000-01-02T10:00:00Z" });              // in no project: takes second place
    await run({ op: "plan_today", title, project_id: mine, occurred_on: "2000-02-11" });
    expect([await picks("2000-02-09"), await picks("2000-02-11")]).toEqual([[[1, made![0].id]], [[1, made![0].id]]]);
    expect(await row(other)).toMatchObject({ status: "open", project_id: theirs });
  });

  it("a pick with no open task makes one, named by its title before its text", async () => {
    await task("zz closed title", { status: "done" });
    const entry = await run(
      { op: "plan_today", title: "zz closed title", text: "1. hook", occurred_on: "2000-02-04" },
      { op: "plan_today", text: "zz only text", occurred_on: "2000-02-04" },
    );
    const { data: made } = await admin.from("items").select("title, notes, status").eq("created_from_entry", entry).order("title");
    expect(made).toEqual([{ title: "zz closed title", notes: "1. hook", status: "open" }, { title: "zz only text", notes: null, status: "open" }]);
    expect(await picks("2000-02-04")).toHaveLength(2);
  });

  it("a new task with the words of one made since the debrief was said is that one; an older one, a promise or another project's stays its own", async () => {
    const title = "zz email video", older = await task("zz older", { started_at: "2000-01-01T10:00:00Z" });
    const [first, second] = [await newEntry(), await newEntry()];                 // both said before either is applied
    expect((await apply(first, [op({ op: "create_item", title }), op({ op: "plan_today", title, occurred_on: "2000-02-15" })])).error).toBeNull();
    expect((await apply(second, [op({ op: "create_item", title: "ZZ email video ", due_date: "2000-03-01" }), op({ op: "plan_today", title: "ZZ email video ", text: "1. hook", occurred_on: "2000-02-15" }),
      op({ op: "create_item", title: "zz older" }), op({ op: "create_item", title, kind: "commitment", committed_to: "Sam" })])).error).toBeNull();
    const { data } = await admin.from("items").select("title, kind, due_date, notes").in("created_from_entry", [first, second]).order("title").order("kind");
    expect(data).toEqual([{ title, kind: "commitment", due_date: null, notes: null }, { title, kind: "task", due_date: "2000-03-01", notes: "1. hook" }, { title: "zz older", kind: "task", due_date: null, notes: null }]);
    expect(await picks("2000-02-15")).toHaveLength(1);
    expect((await row(older)).status).toBe("open");
  });

  it("a pick's text goes on top of the task's details, and nothing there is lost or doubled", async () => {
    const points = "1. hook\n2. the offer";
    const after = async (notes: string | null, card: Record<string, string>) => {
      const id = await task("zz details", { notes });
      await run({ ...pick(id, "2000-02-05"), ...card });
      return (await row(id)).notes;
    };
    expect(await after(null, { text: `${points}\n` })).toBe(points);
    expect(await after("Script: in Drive\n", { text: points })).toBe(`${points}\n\nScript: in Drive\n`);   // said again, the latest are the ones that count
    expect(await after(`${points}\n3. the end`, { text: points })).toBe(`${points}\n3. the end`);
    expect(await after(null, { text: "ZZ details" })).toBeNull();                              // only the title again
    expect(await after(null, { title: "zz other words", text: "zz other words" })).toBeNull();
  });

  it("done closes the open steps too, and said twice it changes and logs nothing more", async () => {
    const parent = await task("zz finished");
    const step = await task("zz finished, step", { parent_id: parent });
    const done = { op: "complete_item", item_id: parent };
    expect((await logged(await run(done, done)))?.map((e) => [e.type, e.text])).toEqual([["done", "zz finished"]]);
    expect((await row(step)).status).toBe("done");
    const before = await row(parent);
    expect(before.status).toBe("done");
    expect(await logged(await run(done))).toEqual([]);
    expect(await row(parent)).toEqual(before);
  });

  it("finished on two days in one debrief, each day keeps its line; the same day said twice is one", async () => {
    const id = await task("zz habit", { repeat: { every: 1, unit: "day" }, due_date: "2000-01-03" });
    const entry = await run(...["2000-01-03", "2000-01-04", "2000-01-04"].map((occurred_on) => ({ op: "complete_item", item_id: id, occurred_on })));
    expect((await logged(entry))?.map((e) => e.occurred_on).sort()).toEqual(["2000-01-03", "2000-01-04"]);
    expect((await admin.from("items").select("id").eq("created_from_entry", entry)).data).toHaveLength(1);     // one next copy
  });

  it("a step with a card of its own is left to that card when its task is finished or dropped in the same debrief", async () => {
    const page = async () => { const p = await task("zz page"); return [p, await task("zz page, images", { parent_id: p })]; };
    const [[p1, s1], [p2, s2], [p3, s3], [p4, s4]] = [await page(), await page(), await page(), await page()];
    await run({ op: "complete_item", item_id: p1 }, { op: "reschedule_item", item_id: s1, due_date: "2000-03-01" });
    await run(pick(s2, "2000-02-12"), { op: "drop_item", item_id: p2 });
    const entry = await run({ op: "complete_item", item_id: p3 }, { op: "complete_item", item_id: s3 });
    await run({ op: "plan_today", title: "zz nothing has this title", occurred_on: "2000-02-12" }, { op: "complete_item", item_id: p4 });
    expect(await row(s1)).toMatchObject({ status: "open", due_date: "2000-03-01" });
    expect((await row(s2)).status).toBe("open");
    expect((await logged(entry))?.map((e) => e.text).sort()).toEqual(["zz page", "zz page, images"]);
    expect((await row(s4)).status).toBe("done");                            // no card of its own
  });

  it("steps finished before stay as they were, whatever happens to their task", async () => {
    for (const card of ["complete_item", "drop_item"]) {
      const parent = await task(`zz ${card}`);
      const step = await task(`zz ${card}, step`, { parent_id: parent, status: "done", completed_at: "2000-01-01T10:00:00Z" });
      const before = await row(step);
      await run({ op: card, item_id: parent });
      expect(await row(step), card).toEqual(before);
    }
  });

  it("done brings a repeating task back, dated from the person's own today", async () => {
    const today = (await admin.rpc("user_today", { p_user: userId })).data as string;
    const same = { kind: "goal", repeat: { every: 1, unit: "week" }, due_time: "17:00:00", notes: "zz", starred: true, position: 7, committed_to: "Sam", project_by_him: true };
    const weekly = await task("zz weekly", { ...same, due_date: "2000-01-07" });
    const undated = await task("zz every day", { repeat: { every: 1, unit: "day" } });
    const dropped = await task("zz dropped weekly", { ...same, status: "dropped" });
    const entry = await run(...[weekly, weekly, undated, dropped].map((item_id) => ({ op: "complete_item", item_id })));
    const { data: copies } = await admin.from("items").select("*").eq("created_from_entry", entry).order("title");
    const friday = addDays(today, (12 - dayOfWeek(today)) % 7);              // the first one from today on
    expect(copies).toHaveLength(2);
    expect(copies![0]).toMatchObject({ title: "zz every day", status: "open", due_date: addDays(today, 1) });
    expect(copies![1]).toMatchObject({ ...same, title: "zz weekly", status: "open", source: "debrief", due_date: friday, first_due_date: friday, times_pushed: 0 });
  });

  it("a repeating task finished and named again in one debrief: the pick and the new day are its next copy's, whichever card comes first", async () => {
    const pat = await someone(), tomorrow = addDays(pat.today, 1), friday = addDays(pat.today, 9);
    for (const [title, pickFirst] of [["zz again", false], ["zz again, the other way round", true]] as const) {
      const id = await pat.task(title, { repeat: { every: 1, unit: "week" }, due_date: pat.today });
      const cards = [{ op: "complete_item", item_id: id }, pick(id, tomorrow)];
      await pat.run(...(pickFirst ? cards.reverse() : cards), { op: "reschedule_item", item_id: id, due_date: friday });
      const [copy, ...more] = await pat.open(title);
      expect([copy.due_date, more]).toEqual([friday, []]);
      expect((await pat.picks(tomorrow))[0]).toEqual([1, copy.id]);
      expect(await row(id)).toMatchObject({ status: "done", due_date: pat.today, times_pushed: 0 });
    }
  });

  it("the same work in new words keeps its task, first day and moves, under the new title; only a card that says so", async () => {
    const old = { due_date: "2000-01-10", first_due_date: "2000-01-05", times_pushed: 2 };
    const [moved, picked, plain, done] = [await task("zz old words", { ...old, status: "dropped" }), await task("zz old words 2", old),
      await task("zz old words 3", old), await task("zz old words 4", { ...old, status: "done" })];
    const entry = await run(
      { op: "reschedule_item", item_id: moved, title: "zz new words", rename: " zz new words ", due_date: "2000-01-12" },
      { ...pick(picked, "2000-02-08"), title: "zz new words 2", rename: "zz new words 2" },
      { op: "reschedule_item", item_id: plain, title: "zz the model's own words" },
      { op: "reschedule_item", item_id: done, rename: "zz new words 4" },
    );
    expect(await row(moved)).toMatchObject({ title: "zz new words", status: "open", due_date: "2000-01-12", first_due_date: "2000-01-05", times_pushed: 3 });
    expect(await row(picked)).toMatchObject({ ...old, title: "zz new words 2" });
    expect(await row(plain)).toMatchObject({ ...old, title: "zz old words 3" });
    expect(await row(done)).toMatchObject({ ...old, title: "zz old words 4", status: "done" });
    expect((await logged(entry))?.map((e) => [e.type, e.text])).toEqual([["pushed", "zz new words"]]);
  });

  it("new words for a task that was ticked since the debrief was read are a new task", async () => {
    const id = await task("zz ticked since", { status: "done" });
    const card = { item_id: id, title: "zz the next one", rename: "zz the next one" };
    const entry = await run({ op: "reschedule_item", ...card, due_date: "2000-03-01" }, { op: "plan_today", ...card, occurred_on: "2000-02-13" });
    const { data: made } = await admin.from("items").select("id, title, status, due_date").eq("created_from_entry", entry).single();
    expect(made).toMatchObject({ title: "zz the next one", status: "open", due_date: "2000-03-01" });
    expect(await picks("2000-02-13")).toEqual([[1, made!.id]]);
    expect(await row(id)).toMatchObject({ title: "zz ticked since", status: "done", due_date: null });
  });

  it("a debrief that waited doesn't bring back a task they deleted since; under new words it does", async () => {
    const [gone, renamed] = [await task("zz deleted since"), await task("zz deleted since 2")];
    const waiting = await newEntry();                                       // said while both were open
    await run({ op: "drop_item", item_id: gone }, { op: "drop_item", item_id: renamed });
    const cards: Record<string, string>[] = [{ op: "reschedule_item", item_id: gone, due_date: "2000-03-01" }, pick(gone, "2000-02-14"), { ...pick(renamed, "2000-02-14"), rename: "zz new words" }];
    expect((await apply(waiting, cards.map(op))).error).toBeNull();
    expect(await row(gone)).toMatchObject({ status: "dropped", due_date: null });
    expect(await row(renamed)).toMatchObject({ status: "open", title: "zz new words" });
    expect(await picks("2000-02-14")).toEqual([[1, renamed]]);
  });

  it("a let-go task isn't taken by its title, and somebody else's id is refused as unknown", async () => {
    const pat = await someone();
    const gone = await pat.task("zz let go", { status: "dropped" });
    await pat.run({ op: "plan_today", title: "zz let go", occurred_on: pat.today });
    expect((await row(gone)).status).toBe("dropped");
    expect(await pat.open("zz let go")).toHaveLength(1);
    expect((await apply(await newEntry(), [op(pick(gone, "2000-02-14"))])).error).toMatchObject({ code: "PT400", message: `unknown item ${gone}` });
  });

  it("dropping takes the open steps along and is logged once; named again, the task is back", async () => {
    const parent = await task("zz dropped");
    const step = await task("zz dropped, step", { parent_id: parent });
    const drop = { op: "drop_item", item_id: parent };
    expect((await logged(await run(drop, drop)))?.map((e) => [e.type, e.text])).toEqual([["dropped", "zz dropped"]]);
    expect((await row(step)).status).toBe("dropped");
    await run({ op: "reschedule_item", item_id: parent });                  // no new day said
    expect(await row(parent)).toMatchObject({ status: "open", due_date: null });
    await run(drop, { op: "reschedule_item", item_id: parent, due_date: "2000-03-01" });
    expect(await row(parent)).toMatchObject({ status: "open", due_date: "2000-03-01" });
    await run(drop, pick(parent, "2000-02-06"));
    expect((await row(parent)).status).toBe("open");
    expect(await picks("2000-02-06")).toEqual([[1, parent]]);
  });

  it("a done task stays done when it is moved or picked", async () => {
    const id = await task("zz stays done", { status: "done" });
    await run({ op: "reschedule_item", item_id: id, due_date: "2000-03-01" }, { op: "reschedule_item", item_id: id }, pick(id, "2000-02-07"));
    expect((await row(id)).status).toBe("done");
  });
});
