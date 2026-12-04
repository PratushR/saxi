// The debrief's notes, written properly. Extraction (Flash-Lite at minimal thinking, one JSON for every change)
// decides that a note is due and gives it a working title and a short version, which loses most of a long ramble: a
// 7-minute reflection came out as 3 sentences (2026-10-18). This writes each such note again from the transcript
// (prompts/compose-note.v2.md): the essence first, then everything he said on its topic, in his voice. The model is
// the debrief's (DEBRIEF_MODEL: Claude Sonnet since 2026-11-28, same quality as Gemini 3.8 Flash and steadier in
// speed, docs/CLAUDE_PLAN.md), then EXTRACT_FALLBACK_MODEL.
// It never fails the entry: if no model goes through, the extractor's short version stays.
import { z } from "zod";
import type { Usage } from "@/lib/ai/gemini";
import { debriefModel, generateJsonWithFallback } from "@/lib/ai/json";
import type { Op } from "@/lib/extraction/schema";
import { loadJson, personalPrompt } from "@/lib/prompts";
import { isChecklist } from "./model";

const Written = z.object({ title: z.string().trim(), text: z.string().trim().min(1) });
const isNoteOp = (o: Op) => o.op === "create_note" || o.op === "append_to_note";

/** The end of an existing note, starting at a paragraph (or line), so the writer never carries on a cut-off sentence. */
export function noteTail(body: string, max = 1500): string {
  if (body.length <= max) return body;
  const tail = body.slice(-max);
  const para = tail.indexOf("\n\n");
  return para >= 0 && para < max / 2 ? tail.slice(para + 2) : tail.slice(tail.indexOf("\n") + 1);
}

/** What the writer reads for one note op. `existing`: the body of the note an addition goes to. */
export function composeMessage(day: string, op: Op, ops: Op[], transcript: string, existing: string | null): string {
  const others = ops.filter((o) => o !== op).map((o) => (isNoteOp(o) ? `note: ${o.title}` : `${o.op}: ${o.title || o.text}`.slice(0, 140)));
  return [
    `DAY: ${day}`,
    op.op === "append_to_note"
      ? `ADD TO THIS NOTE: "${op.title}"${existing !== null && isChecklist(existing) ? " (a checklist)" : ""}\nIT ENDS WITH:\n${noteTail(existing ?? "")}`
      : `A NEW NOTE. Working title: "${op.title}"`,
    `THE EXTRACTOR'S SHORT VERSION (its topic; it misses most of it): ${op.text}`,
    `OTHER NOTES AND CHANGES FROM THIS RECORDING (not for this note): ${JSON.stringify(others)}`,
    `TRANSCRIPT:\n${transcript}`,
  ].join("\n\n");
}

/**
 * Every create_note / append_to_note op with its note written from the transcript (in parallel). `bodyOf` reads the
 * note an addition goes to. Returns the ops (others untouched) and what each call used, or why it kept the short version.
 */
export async function composeNotes(ops: Op[], transcript: string, day: string, bodyOf: (noteId: string) => Promise<string | null>) {
  const prompt = await personalPrompt("compose-note.v2");
  const schema = loadJson<object>("compose-note.v1.schema.json");
  const models = [...new Set([debriefModel(), process.env.EXTRACT_FALLBACK_MODEL])].filter((m): m is string => Boolean(m));
  const runs: (Usage | { error: string })[] = [];
  const out = await Promise.all(ops.map(async (op) => {
    if (!isNoteOp(op)) return op;
    const user = composeMessage(day, op, ops, transcript, op.op === "append_to_note" ? await bodyOf(op.note_id) : null);
    const errors: string[] = [];
    for (const model of models) {
      try {
        const { value, usage } = await generateJsonWithFallback(
          { system: prompt.body, user, schema, thinking: "low" }, (t) => Written.parse(JSON.parse(t)), { model });
        runs.push(usage);
        return { ...op, text: value.text, title: op.op === "create_note" && value.title ? value.title.slice(0, 120) : op.title };
      } catch (e) {
        errors.push(`${model}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300));
      }
    }
    runs.push({ error: errors.join(" | ") });
    return op;
  }));
  return { ops: out, runs, promptId: prompt.id };
}
