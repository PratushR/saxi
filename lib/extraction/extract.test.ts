import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerRounds, buildUserMessage, noteDigest, type ExtractionContext } from "./context";
import { Extraction, ModelOp, Op, parseExtraction } from "./schema";

vi.mock("@/lib/ai/gemini", () => ({ generateJson: vi.fn() }));
vi.mock("@/lib/ai/claude", () => ({ generateJson: vi.fn() }));
const gemini = await import("@/lib/ai/gemini");
const claude = await import("@/lib/ai/claude");
const { extract, keepKnownIds } = await import("./extract");
const { debriefModel, generateJsonWithFallback } = await import("@/lib/ai/json");
const { withUser } = await import("@/lib/request-user");

const ITEM = "00000000-0000-4000-9000-000000000001";
const PROJECT = "00000000-0000-4000-8000-000000000001";
const NOTE = "00000000-0000-4000-a000-000000000001";
const ctx: ExtractionContext = {
  now: new Date("2026-10-10T21:40:00+05:30"),
  kind: "debrief",
  projects: [{ id: PROJECT, name: "Northwind GTM pipeline", aliases: ["Northwind"] }],
  openItems: [{ id: ITEM, title: "Send demo video", project: "Northwind GTM pipeline", due: "2026-10-15", kind: "commitment", committed_to: "client", times_pushed: 0 }],
  notes: [{ id: NOTE, title: "Office space", checklist: false, text: "Koramangala: 50k a month" }],
  recentSummaries: [],
};
const op = (o: Partial<Op>): Op => ({
  op: "log_done", item_id: "", note_id: "", project_id: "", new_project_name: "", kind: "none", title: "", text: "",
  due_date: "", occurred_on: "", committed_to: "", why: "", reopen_if: "", confidence: "high", evidence: "", ...o,
});
const output = (ops: Op[], entry_day = "2026-10-10") => JSON.stringify({ entry_day, summary: "s", energy: 0, questions: [], ops });

describe("schema", () => {
  it("matches prompts/extract.v2.schema.json", () => {
    const json = JSON.parse(readFileSync("prompts/extract.v2.schema.json", "utf8"));
    const opJson = json.properties.ops.items;
    expect(Object.keys(ModelOp.shape).sort()).toEqual([...opJson.required].sort());
    expect(Object.keys(Extraction.shape).sort()).toEqual([...json.required].sort());
    expect(Op.shape.op.options).toEqual(opJson.properties.op.enum);
    expect(Op.shape.kind.options).toEqual(opJson.properties.kind.enum);
    expect(Op.shape.confidence.options).toEqual(opJson.properties.confidence.enum);
  });

  it("accepts enum values in any capitalisation and code fences", () => {
    const raw = "```json\n" + output([{ ...op({}), op: "Log_Done" as never, confidence: "High" as never }]) + "\n```";
    expect(parseExtraction(raw).ops[0]).toMatchObject({ op: "log_done", confidence: "high" });
  });

  it("rejects malformed dates", () => {
    expect(() => parseExtraction(output([op({ due_date: "next Tuesday" })]))).toThrow();
  });

  it("a card can give its old task a new title, but never the model", () => {
    const card = op({ op: "reschedule_item", item_id: ITEM, title: "Send the new demo", rename: "Send the new demo" });
    expect(Extraction.parse(JSON.parse(output([card]))).ops).toEqual([card]);
    expect(() => parseExtraction(output([card]))).toThrow(/rename/);
  });
});

describe("keepKnownIds", () => {
  it("drops invented ids and item ops without an id, keeps the rest", () => {
    const ext = parseExtraction(output([
      op({ op: "complete_item", item_id: ITEM }),
      op({ op: "complete_item", item_id: "00000000-0000-4000-9000-0000000000ff" }),
      op({ op: "log_done", project_id: "not-a-project" }),
      op({ op: "drop_item" }),
      op({ op: "log_done", project_id: PROJECT, title: "Shipped the scoring step" }),
    ]));
    const { extraction, dropped } = keepKnownIds(ext, ctx);
    expect(extraction.ops.map((o) => o.op)).toEqual(["complete_item", "log_done"]);
    expect(dropped.map((d) => d.reason)).toEqual(["unknown item_id", "unknown project_id", "missing item_id"]);
  });

  it("lets the order's own id through on one card, all of it is out, and not in a week that is won: it would be the next week's", () => {
    const ORDER = "00000000-0000-4000-9000-000000000020";
    const order = { id: ORDER, title: "1 long video and 3 shorts", project: "Videos", project_id: PROJECT, piece: null, day: "2026-10-12", evening: true };
    const ext = parseExtraction(output((["complete_item", "plan_today", "reschedule_item", "drop_item", "log_done", "flag_blocker", "log_progress"] as const).map((o) => op({ op: o, item_id: ORDER, title: "x" }))));
    expect(keepKnownIds(ext, { ...ctx, order }).extraction.ops.map((o) => o.op)).toEqual(["complete_item"]);
    expect(keepKnownIds(ext, { ...ctx, order: { ...order, won: true } }).extraction.ops).toEqual([]);
    expect(keepKnownIds(ext, ctx).extraction.ops).toEqual([]);
  });

  it("repairs a pick whose item_id holds a title, and an op with no title (his words from evidence)", () => {
    const ext = parseExtraction(output([
      op({ op: "create_item", title: "Record three video samples" }),
      op({ op: "plan_today", item_id: "Record three video samples", occurred_on: "2026-10-11" }),
      op({ op: "log_done", evidence: "updated the landing page." }),
      op({ op: "log_win" }),
    ]));
    const { extraction, dropped } = keepKnownIds(ext, ctx);
    expect(extraction.ops.map((o) => [o.op, o.item_id, o.title])).toEqual([
      ["create_item", "", "Record three video samples"],
      ["plan_today", "", "Record three video samples"],
      ["log_done", "", "Updated the landing page"],
    ]);
    expect(dropped.map((d) => d.reason)).toEqual(["no title"]);
  });

  it("drops note ops with an invented, missing or empty target, keeps real ones and new notes", () => {
    const ext = parseExtraction(output([
      op({ op: "append_to_note", note_id: NOTE, text: "HSR: 45k a month" }),
      op({ op: "append_to_note", note_id: "00000000-0000-4000-a000-0000000000ff", text: "x" }),
      op({ op: "append_to_note", text: "no target" }),
      op({ op: "append_to_note", note_id: NOTE, text: "  " }),
      op({ op: "create_note", title: "Gift ideas", text: "A Kindle" }),
    ]));
    const { extraction, dropped } = keepKnownIds(ext, ctx);
    expect(extraction.ops.map((o) => o.op)).toEqual(["append_to_note", "create_note"]);
    expect(dropped.map((d) => d.reason)).toEqual(["unknown note_id", "missing note_id", "nothing to add"]);
  });

  it("keeps entry_day inside the last 7 days", () => {
    expect(keepKnownIds(parseExtraction(output([], "2026-10-09")), ctx).extraction.entry_day).toBe("2026-10-09");
    expect(keepKnownIds(parseExtraction(output([], "2025-01-01")), ctx).extraction.entry_day).toBe("2026-10-10");
  });
});

describe("closeFinishedItems", () => {
  it("turns a receipt on an open item into closing it, leaves plain receipts alone", async () => {
    const { closeFinishedItems } = await import("./extract");
    const ops = closeFinishedItems([op({ op: "log_done", item_id: ITEM }), op({ op: "log_done", text: "Fixed a bug" })]);
    expect(ops.map((o) => [o.op, o.item_id])).toEqual([["complete_item", ITEM], ["log_done", ""]]);
  });
});

describe("notes in the context", () => {
  it("digests the start of a note, flags one that ends in checkboxes, and skips empty notes", () => {
    expect(noteDigest({ id: "a", title: " Office ", body: "x".repeat(400) }))
      .toEqual({ id: "a", title: "Office", checklist: false, text: "x".repeat(300) });
    expect(noteDigest({ id: "b", title: "", body: "- [ ] eggs\n- [x] milk\n" }))
      .toEqual({ id: "b", title: "", checklist: true, text: "- [ ] eggs\n- [x] milk" });
    expect(noteDigest({ id: "c", title: " ", body: "\n" })).toBeNull();
  });

  it("puts the notes in the user message", () => {
    expect(buildUserMessage(ctx, "hi")).toContain(`NOTES (max 200, most recently edited first; text is the start of each note): [{"id":"${NOTE}"`);
  });
});

describe("linkNewPicks", () => {
  it("snaps a paraphrased pick to the new task's exact title, leaves unrelated picks alone", async () => {
    const { linkNewPicks } = await import("./dedupe");
    const ops = linkNewPicks([
      op({ op: "create_item", title: "Deploy scoring step on a small batch" }),
      op({ op: "create_item", title: "Write Content Engine Lab launch post" }),
      op({ op: "plan_today", title: "Deploy the Northwind scoring step on a small batch" }),
      op({ op: "plan_today", title: "Write the Content Engine Lab launch post outline at least" }),
      op({ op: "plan_today", title: "Call the accountant about the GST notice" }),
    ]);
    expect(ops.slice(2).map((o) => o.title)).toEqual([
      "Deploy scoring step on a small batch",
      "Write Content Engine Lab launch post",
      "Call the accountant about the GST notice",
    ]);
  });
});

describe("snapToExistingProjects", () => {
  it("turns 'Sakshi app' into the existing Sakshi project, keeps a genuinely new one", async () => {
    const { snapToExistingProjects } = await import("./dedupe");
    const SAKSHI = "00000000-0000-4000-8000-000000000008";
    const c = { ...ctx, projects: [...ctx.projects, { id: SAKSHI, name: "Sakshi", aliases: ["this app", "debrief app"] }] };
    const { ops, dropped } = snapToExistingProjects([
      op({ op: "create_project", new_project_name: "Sakshi app" }),
      op({ op: "log_done", new_project_name: "Sakshi app", text: "Shipped archive" }),
      op({ op: "create_project", new_project_name: "Wedding planning" }),
      op({ op: "create_item", new_project_name: "Wedding planning", title: "Book venue" }),
    ], c);
    expect(ops.map((o) => [o.op, o.project_id, o.new_project_name])).toEqual([
      ["log_done", SAKSHI, "Sakshi app"],              // heard name kept, so apply learns the alias
      ["create_project", "", "Wedding planning"],
      ["create_item", "", "Wedding planning"],
    ]);
    expect(dropped[0].reason).toBe('matches existing project "Sakshi"');
  });
});

describe("matchNewProjects", () => {
  const ops = [
    op({ op: "create_project", new_project_name: "lead tool" }),
    op({ op: "log_done", new_project_name: "lead tool", text: "Shipped scoring" }),
    op({ op: "create_project", new_project_name: "Wedding planning" }),
  ];

  it("merges what Gemini says is the same project, ignores invented ids, keeps new ones", async () => {
    const { matchNewProjects } = await import("./dedupe");
    vi.mocked(gemini.generateJson).mockResolvedValueOnce({
      text: JSON.stringify({ matches: [
        { heard: "lead tool", project_id: PROJECT, reason: "lead enrichment is Northwind" },
        { heard: "Wedding planning", project_id: "00000000-0000-4000-8000-0000000000ff", reason: "invented" },
      ] }),
      usage: { provider: "gemini", model: "m", ms: 1 },
    });
    const r = await matchNewProjects(ops, ctx);
    expect(r.ops.map((o) => [o.op, o.project_id, o.new_project_name])).toEqual([
      ["log_done", PROJECT, "lead tool"],
      ["create_project", "", "Wedding planning"],
    ]);
    expect(r.dropped.map((d) => d.reason)).toEqual(['same project as "Northwind GTM pipeline"']);
  });

  it("never blocks extraction: on failure the ops pass through unchanged", async () => {
    const { matchNewProjects } = await import("./dedupe");
    vi.mocked(gemini.generateJson).mockRejectedValueOnce(new Error("429"));
    vi.mocked(claude.generateJson).mockRejectedValueOnce(new Error("503"));
    const r = await matchNewProjects(ops, ctx);
    expect(r.ops).toEqual(ops);
    expect(r.error).toMatch(/429/);
  });

  it("makes no call when no new project is proposed", async () => {
    const { matchNewProjects } = await import("./dedupe");
    vi.mocked(gemini.generateJson).mockClear();
    await matchNewProjects([op({ op: "log_done", project_id: PROJECT })], ctx);
    expect(gemini.generateJson).not.toHaveBeenCalled();
  });
});

describe("extract fallback", () => {
  const usage = (provider: string) => ({ provider, model: "m", ms: 1 });

  // The chain under test: Gemini's default model, then Claude Haiku as the last resort.
  beforeEach(() => {
    vi.mocked(gemini.generateJson).mockReset();
    vi.mocked(claude.generateJson).mockReset();
    for (const name of ["EXTRACT_MODEL", "EXTRACT_FALLBACK_MODEL", "DEBRIEF_MODEL", "OWNER_MODEL", "OWNER_DEBRIEF_MODEL"]) vi.stubEnv(name, "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("uses Gemini when it works", async () => {
    vi.mocked(gemini.generateJson).mockResolvedValueOnce({ text: output([op({})]), usage: usage("gemini") });
    const r = await extract(ctx, "did a thing");
    expect(r.usage.provider).toBe("gemini");
    expect(claude.generateJson).not.toHaveBeenCalled();
  });

  it("falls back to Claude Haiku when Gemini errors or returns invalid JSON", async () => {
    vi.mocked(gemini.generateJson).mockResolvedValueOnce({ text: "not json", usage: usage("gemini") });
    vi.mocked(claude.generateJson).mockResolvedValueOnce({ text: output([op({})]), usage: usage("claude") });
    const r = await extract(ctx, "did a thing");
    expect(r.usage.provider).toBe("claude");
    expect(r.fallbackFrom).toMatch(/^gemini:/);
    expect(vi.mocked(claude.generateJson).mock.calls[0][0].model).toBe("claude-haiku-5-5");
  });

  it("throws with both reasons when both fail", async () => {
    vi.mocked(gemini.generateJson).mockRejectedValueOnce(new Error("429 quota"));
    vi.mocked(claude.generateJson).mockRejectedValueOnce(new Error("503"));
    await expect(extract(ctx, "x")).rejects.toThrow(/gemini: 429 quota \| claude claude-haiku-5-5: 503/);
  });

  it("with Claude first, falls to Gemini and asks no second Claude model", async () => {
    vi.stubEnv("DEBRIEF_MODEL", "claude-sonnet-5-5");
    vi.stubEnv("EXTRACT_FALLBACK_MODEL", "gemini-3.8-flash");
    vi.mocked(claude.generateJson).mockRejectedValueOnce(new Error("credit balance is too low"));
    vi.mocked(gemini.generateJson).mockRejectedValueOnce(new Error("503"));
    await expect(extract(ctx, "x")).rejects.toThrow(/claude: credit balance is too low \| gemini gemini-3.8-flash: 503$/);
    expect(claude.generateJson).toHaveBeenCalledTimes(1);
  });

  it("the owner's own models: OWNER_DEBRIEF_MODEL for the debrief, OWNER_MODEL for other jobs, nobody else's", async () => {
    vi.stubEnv("DEBRIEF_MODEL", "claude-sonnet-5-5");
    vi.stubEnv("OWNER_DEBRIEF_MODEL", "claude-opus-5-5");
    vi.stubEnv("OWNER_MODEL", "claude-sonnet-5-5");
    vi.mocked(claude.generateJson).mockResolvedValue({ text: "{}", usage: usage("claude") });
    vi.mocked(gemini.generateJson).mockResolvedValue({ text: "{}", usage: usage("gemini") });
    const other = async () => (await generateJsonWithFallback({ system: "", user: "", schema: {} }, (t) => t)).usage.provider;

    // withUser, not extract(): a user's extract reads their name from the database.
    await withUser({ id: "me", owner: true }, async () => {
      expect(debriefModel()).toBe("claude-opus-5-5");
      expect(await other()).toBe("claude");
    });
    expect(vi.mocked(claude.generateJson).mock.calls[0][0].model).toBe("claude-sonnet-5-5");

    await withUser({ id: "them", owner: false }, async () => {
      expect(debriefModel()).toBe("claude-sonnet-5-5");
      expect(await other()).toBe("gemini");                          // Gemini's default, as before
    });
    expect(debriefModel()).toBe("claude-sonnet-5-5");                // evals and tools: no user
  });
});

describe("memory in the debrief (cycle 3)", () => {
  it("reads the brief before the recent summaries, and a review only when he talks one through", () => {
    const m = buildUserMessage({ ...ctx, brief: "## How to file his time\n- Sam → Northwind" }, "hi");
    expect(m.indexOf("SAXI'S BRIEF")).toBeLessThan(m.indexOf("RECENT SUMMARIES"));
    expect(m).toContain("- Sam → Northwind");
    expect(m).not.toContain("REVIEW HE IS TALKING THROUGH");
    expect(buildUserMessage({ ...ctx, kind: "review", review: "Suggested picks:\n- Send invoice [item_id x]" }, "hi"))
      .toContain("REVIEW HE IS TALKING THROUGH:\nSuggested picks:");
  });
  it("counts the rounds of questions he answered", () => {
    expect(answerRounds("ramble")).toBe(0);
    expect(answerRounds("ramble\n\nSaxi asked: Monday?\nHe answered: yes\n\nSaxi asked: Which project?\nHe answered: Saxi")).toBe(2);
  });
});
