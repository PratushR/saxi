// Transcript -> validated ledger ops. DEBRIEF_MODEL first; the next model in lib/ai/json.ts's chain if it errors,
// is out of quota or credits, or returns output that fails validation. Then duplicate checks (dedupe.ts).
import type { Usage } from "@/lib/ai/gemini";
import { debriefModel, generateJsonWithFallback, type Provider } from "@/lib/ai/json";
import { loadJson, personalPrompt } from "@/lib/prompts";
import { daysBetween, localDay } from "@/lib/time";
import { buildUserMessage, type ExtractionContext } from "./context";
import { linkNewPicks, matchNewProjects, snapToExistingProjects, type Dropped } from "./dedupe";
import { pickText } from "./order";
import { NEEDS_ITEM, parseExtraction, type Extraction } from "./schema";

export type { Dropped };
export type ExtractResult = {
  extraction: Extraction;
  dropped: Dropped[];
  usage: Usage;
  promptId: string;
  fallbackFrom?: string;      // why the primary provider was skipped, if it was
  projectMatch?: { usage?: Usage; error?: string };
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What an op is about, when the model left title and text empty: his own words from evidence. */
const fromEvidence = (op: Extraction["ops"][number]) => {
  const e = op.evidence.trim().replace(/[.,;]+$/, "");
  return e ? e[0].toUpperCase() + e.slice(1) : "";
};

/**
 * Drop ops that point at IDs we never gave the model, and keep entry_day inside the calendar. Two slips are repaired
 * first: a pick whose item_id holds a task's title (the title goes where it belongs), and an op with no title or text
 * (it takes his words from evidence).
 */
export function keepKnownIds(ext: Extraction, ctx: ExtractionContext): { extraction: Extraction; dropped: Dropped[] } {
  const items = new Set(ctx.openItems.map((i) => i.id));
  const projects = new Set(ctx.projects.map((p) => p.id));
  const notes = new Set(ctx.notes.map((n) => n.id));
  // The order's own row isn't an open item. One card may carry its id: all of this week's is out.
  const known = (op: Extraction["ops"][number]) => items.has(op.item_id) || (op.op === "complete_item" && op.item_id === ctx.order?.id && !ctx.order.won);
  const dropped: Dropped[] = [];
  const repaired = ext.ops.map((op) => {
    let o = op;
    if (o.op === "plan_today" && o.item_id && !items.has(o.item_id) && !UUID.test(o.item_id)) o = { ...o, title: o.title || o.item_id, item_id: "" };
    if (!o.title.trim() && !o.text.trim() && !NEEDS_ITEM.has(o.op) && !(o.op === "plan_today" && o.item_id)) o = { ...o, title: fromEvidence(o) };
    return o;
  });
  const ops = repaired.filter((op) => {
    const reason =
      op.item_id && !known(op) ? "unknown item_id"
      : op.project_id && !projects.has(op.project_id) ? "unknown project_id"
      : op.note_id && !notes.has(op.note_id) ? "unknown note_id"
      : NEEDS_ITEM.has(op.op) && !op.item_id ? "missing item_id"
      : op.op === "append_to_note" && !op.note_id ? "missing note_id"
      : op.op === "append_to_note" && !op.text.trim() ? "nothing to add"
      : !op.title.trim() && !op.text.trim() && !op.item_id ? "no title"
      : null;
    if (reason) dropped.push({ op, reason });
    return !reason;
  });
  const today = localDay(ctx.now);
  const back = daysBetween(ext.entry_day, today);
  const entry_day = back >= 0 && back <= 7 ? ext.entry_day : today;
  return { extraction: { ...ext, entry_day, ops }, dropped };
}

/** Finished work on an open item closes it. The model sometimes logs it as a receipt on that item, which would leave it open. */
export const closeFinishedItems = (ops: Extraction["ops"]) =>
  ops.map((op) => (op.op === "log_done" && op.item_id ? { ...op, op: "complete_item" as const } : op));

export async function extract(
  ctx: ExtractionContext,
  transcript: string,
  opts: { provider?: Provider; model?: string } = {},
): Promise<ExtractResult> {
  const prompt = await personalPrompt("extract.v6");
  const schema = loadJson<object>("extract.v2.schema.json");
  let result;
  try {
    result = await generateJsonWithFallback(
      { system: prompt.body, user: buildUserMessage(ctx, transcript), schema },
      (text) => keepKnownIds(parseExtraction(text), ctx),
      { ...opts, primary: debriefModel() },
    );
  } catch (e) {
    throw new Error(`Extraction didn't go through. ${e instanceof Error ? e.message : e}`);
  }
  const { extraction, dropped } = result.value;

  const snapped = snapToExistingProjects(closeFinishedItems(extraction.ops), ctx);
  const matched = await matchNewProjects(snapped.ops, ctx);
  extraction.ops = pickText(linkNewPicks(matched.ops), ctx);
  dropped.push(...snapped.dropped, ...matched.dropped);

  return {
    extraction, dropped, usage: result.usage, promptId: prompt.id, fallbackFrom: result.fallbackFrom,
    projectMatch: matched.usage || matched.error ? { usage: matched.usage, error: matched.error } : undefined,
  };
}
