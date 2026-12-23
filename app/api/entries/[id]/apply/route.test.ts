import { expect, it, vi } from "vitest";
import type { Op } from "@/lib/extraction/schema";

// No network, no database: the signed-in client only shows what would be applied.
const rpc = vi.fn(async () => ({ data: { applied: 1 }, error: null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }), getUserId: async () => "pat" }));
const { POST } = await import("./route");

const card: Op = {
  op: "reschedule_item", item_id: "intro", note_id: "", project_id: "videos", new_project_name: "", kind: "task", title: "Shoot the clip", text: "",
  due_date: "", occurred_on: "", committed_to: "", why: "", reopen_if: "", confidence: "high", evidence: "", rename: "Shoot the clip",
};
const apply = (ops: unknown[]) =>
  POST(new Request("http://saxi.test", { method: "POST", body: JSON.stringify({ ops }) }), { params: Promise.resolve({ id: "e1" }) });

it("applies the ticked cards as they are, an old task's new title included", async () => {
  expect((await apply([card])).status).toBe(200);
  expect(rpc).toHaveBeenLastCalledWith("apply_extraction", { p_entry_id: "e1", p_ops: [card] });
  expect((await apply([{ ...card, anything: "else" }])).status).toBe(400);
});
