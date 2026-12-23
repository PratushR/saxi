// Where the same-work pass meets the pipeline: a joined card is what the entry keeps and what auto-apply applies.
// The database, the models and the other passes are stand-ins.
import { expect, it, vi } from "vitest";
import type { Op } from "@/lib/extraction/schema";

const op = (o: Partial<Op>): Op => ({
  op: "create_item", item_id: "", note_id: "", project_id: "videos", new_project_name: "", kind: "task", title: "Shoot the clip", text: "",
  due_date: "2027-02-03", occurred_on: "", committed_to: "", why: "", reopen_if: "", confidence: "high", evidence: "", ...o,
});
const said = op({}), joined = op({ op: "reschedule_item", item_id: "intro", rename: "Shoot the clip" });
const usage = { provider: "gemini", model: "m", ms: 1 };

const row = { user_id: "pat", timezone: "Asia/Kolkata", created_at: "2027-02-01T16:10:00Z", auto_apply_high_confidence: true };
const saved: unknown[] = [];
const rpc = vi.fn(async (name: string) => ({
  data: name === "claim_entry" ? [{ ...row, id: "e1", kind: "debrief", status: "extracting", transcript: "what was said" }] : null, error: null,
}));
/** Any query: one row where one is asked for, else none. */
const from = () => {
  let data: unknown = [];
  const q: object = new Proxy({}, {
    get: (_, name) => name === "then" ? (done: (r: unknown) => void) => done({ data, error: null })
      : (arg: unknown) => { if (name === "maybeSingle") data = row; if (name === "update") saved.push(arg); return q; },
  });
  return q;
};
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from, rpc }) }));
vi.mock("@/lib/extraction/extract", () => ({ extract: async () => ({
  extraction: { entry_day: "2027-02-01", summary: "", energy: 0, questions: [], ops: [said] }, dropped: [], usage, promptId: "extract.v6",
}) }));
vi.mock("@/lib/extraction/dedupe", () => ({ matchSameWork: async () => ({ becomes: new Map([[said, [joined]]]), dropped: [], usage }) }));
vi.mock("@/lib/answer/load", () => ({ loadAnswerData: async () => ({}) }));
vi.mock("@/lib/answer/answer", () => ({ answer: async () => ({ reply: { answer: "" }, usage, promptId: "answer.v7" }), onlyAsked: () => false }));
const { processEntry } = await import("./process-entry");

it("keeps the joined card with its new title, and auto-apply applies that one", async () => {
  await processEntry("e1");
  expect(saved.at(-1)).toMatchObject({ status: "needs_review", extraction: { ops: [joined] }, models: { same_work: usage }, prompt_versions: { same_work: "same-work.v1" } });
  expect(rpc).toHaveBeenLastCalledWith("apply_extraction", { p_entry_id: "e1", p_ops: [joined] });
});
