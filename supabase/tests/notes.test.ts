// Notes' database guarantees, against the real project DB, signed in as the owner (save_notes uses RLS and
// auth.uid()). Every note it makes is titled "zz notes test" and deleted after. Skipped without .env keys.
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";
import { signInAsOwner } from "./sign-in";

try { process.loadEnvFile(".env"); } catch { /* no .env: suite is skipped */ }
const hasDb = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
const TITLE = "zz notes test";

describe.skipIf(!hasDb)("notes", () => {
  const admin = hasDb ? createAdminClient() : (null as never);
  const owner = hasDb
    ? createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
    : (null as never);
  let userId = "";

  beforeAll(async () => {
    userId = await getOwnerId(admin);
    await signInAsOwner(admin, owner);
  });
  afterAll(async () => {
    await admin.from("notes").delete().eq("user_id", userId).eq("title", TITLE);
  });

  const save = async (id: string, body: string, updated_at: string) => {
    const { error } = await owner.rpc("save_notes", { p_notes: [{ id, title: TITLE, body, created_at: updated_at, updated_at }] });
    if (error) throw error;
    return (await admin.from("notes").select("user_id, body, archived, trashed_at").eq("id", id).single()).data!;
  };

  it("stores a phone-made note under the owner, with defaults filled in", async () => {
    const row = await save(crypto.randomUUID(), "first", "2026-10-11T10:00:00.000Z");
    expect(row).toEqual({ user_id: userId, body: "first", archived: false, trashed_at: null });
  });

  it("lets the newer write win, whichever arrives last", async () => {
    const id = crypto.randomUUID();
    await save(id, "laptop, newer", "2026-10-11T10:05:00.000Z");
    expect((await save(id, "phone, older, sent late", "2026-10-11T10:01:00.000Z")).body).toBe("laptop, newer");
    expect((await save(id, "phone, newest", "2026-10-11T10:09:00.000Z")).body).toBe("phone, newest");
  });

  it("tells a signed-in device about another device's change (Realtime)", async () => {
    const id = crypto.randomUUID();
    let writes = 0;
    let again: ReturnType<typeof setInterval> | undefined;
    const heard = new Promise<string>((resolve) => {
      const channel = owner.channel(`notes-test-${id}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "notes" }, (p) => {
          if ((p.new as { id?: string }).id === id) resolve((p.new as { body: string }).body);
        })
        .subscribe((status) => {
          // The change feed attaches a moment after SUBSCRIBED, later while other test files keep the database
          // busy, and a write in that gap is never heard. So write again (a newer copy) every 2 s until one is.
          if (status !== "SUBSCRIBED") return;
          const write = () => void save(id, "from the laptop", new Date(Date.UTC(2026, 9, 11, 11, 0, ++writes)).toISOString());
          setTimeout(write, 1500);
          again = setInterval(write, 2000);
        });
      setTimeout(() => { clearInterval(again); void owner.removeChannel(channel); }, 15_000);
    });
    expect(await heard).toBe("from the laptop");
    clearInterval(again);
  }, 20_000);

  describe("version history", () => {
    const write = async (id: string, fields: Record<string, unknown>, updated_at: string) => {
      const { error } = await owner.rpc("save_notes", {
        p_notes: [{ id, title: TITLE, body: "", created_at: "2026-10-11T08:00:00.000Z", ...fields, updated_at }],
      });
      if (error) throw error;
    };
    const versions = async (id: string) =>
      ((await owner.from("note_versions").select("id, body, saved_at").eq("note_id", id).order("saved_at")).data ?? []);

    it("keeps the text from before an edit that comes after a 10-minute pause, and nothing in between", async () => {
      const id = crypto.randomUUID();
      await write(id, { body: "v1" }, "2026-10-11T08:00:00.000Z");
      await write(id, { body: "v1 typed on" }, "2026-10-11T08:00:05.000Z");        // same session
      await write(id, { body: "v1 typed on", archived: true }, "2026-10-11T09:00:00.000Z"); // only archived
      await write(id, { body: "v2", archived: true }, "2026-10-11T09:30:00.000Z");    // a new session
      expect((await versions(id)).map((v) => v.body)).toEqual(["v1 typed on"]);
    });

    it("restores a version and keeps the current text as a version, so a restore can be undone", async () => {
      const id = crypto.randomUUID();
      await write(id, { body: "old" }, "2026-10-11T08:00:00.000Z");
      await write(id, { body: "new" }, "2026-10-11T09:00:00.000Z");
      const [v] = await versions(id);
      const { data, error } = await owner.rpc("restore_note_version", { p_version: v.id });
      expect(error).toBeNull();
      expect(data.body).toBe("old");
      expect((await versions(id)).map((x) => x.body)).toEqual(["old", "new"]);
    });

    it("can't be written directly or read by signed-out visitors", async () => {
      const id = crypto.randomUUID();
      await write(id, { body: "x" }, "2026-10-11T08:00:00.000Z");
      const insert = await owner.from("note_versions").insert({ note_id: id, user_id: userId, title: "", body: "forged", saved_at: new Date().toISOString() });
      expect(insert.error).not.toBeNull();
      const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
      const { data } = await anon.from("note_versions").select("id").limit(1);
      expect(data ?? []).toEqual([]);
    });
  });

  it("is invisible to signed-out visitors", async () => {
    const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      auth: { persistSession: false },
    });
    const { data, error } = await anon.from("notes").select("id").limit(1);
    expect(error !== null || (data ?? []).length === 0).toBe(true);
    expect((await anon.rpc("save_notes", { p_notes: [] })).error).not.toBeNull();
  });
});
