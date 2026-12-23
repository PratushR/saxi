// Zod mirror of prompts/extract.v2.schema.json (extract.test.ts keeps the two in sync), and the one field code adds.
import { z } from "zod";

export const OP_TYPES = [
  "complete_item", "create_item", "reschedule_item", "log_progress", "log_done", "flag_blocker",
  "drop_item", "plan_today", "log_decision", "log_win", "capture_idea", "create_project",
  "create_note", "append_to_note",
] as const;
export const ITEM_KINDS = ["task", "commitment", "goal", "none"] as const;
export const CONFIDENCE = ["high", "low"] as const;

const dayOrEmpty = z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/, "YYYY-MM-DD or empty");

export const Op = z.strictObject({
  op: z.enum(OP_TYPES),
  item_id: z.string(),
  note_id: z.string(),
  project_id: z.string(),
  new_project_name: z.string(),
  kind: z.enum(ITEM_KINDS),
  title: z.string(),
  text: z.string(),
  due_date: dayOrEmpty,
  occurred_on: dayOrEmpty,
  committed_to: z.string(),
  why: z.string(),
  reopen_if: z.string(),
  confidence: z.enum(CONFIDENCE),
  evidence: z.string(),
  rename: z.string().optional(),                               // the title its old task takes; only matchSameWork writes it
});
/** A card as the model may write it: without `rename`, which is refused like any field it wasn't asked for. */
export const ModelOp = Op.omit({ rename: true });

export const Extraction = z.strictObject({
  entry_day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  summary: z.string(),
  energy: z.number().int().transform((n) => (n >= 1 && n <= 5 ? n : 0)),
  questions: z.array(z.string()).transform((q) => q.slice(0, 2)),
  ops: z.array(Op),
});

export type Op = z.infer<typeof Op>;
export type Extraction = z.infer<typeof Extraction>;

/** Ops that change an existing item and are meaningless without its id. */
export const NEEDS_ITEM = new Set<Op["op"]>(["complete_item", "reschedule_item", "flag_blocker", "drop_item"]);

/**
 * Parse model output. Structured outputs don't guarantee enum capitalisation, and the free fallback
 * models sometimes wrap JSON in a code fence, so normalise both before validating.
 */
export function parseExtraction(text: string): Extraction {
  const json = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  for (const op of Array.isArray(json?.ops) ? json.ops : []) {
    for (const key of ["op", "kind", "confidence"]) {
      if (typeof op?.[key] === "string") op[key] = op[key].trim().toLowerCase();
    }
  }
  return Extraction.extend({ ops: z.array(ModelOp) }).parse(json);
}
