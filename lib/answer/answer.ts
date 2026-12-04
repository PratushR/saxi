// The spoken reply: what he asked Saxi in a recording, answered from his own data. Lookups only.
// Same fallback chain as extraction; the caller decides what a failure means (it never fails the entry).
import { z } from "zod";
import type { Usage } from "@/lib/ai/gemini";
import { generateJsonWithFallback, type JsonCall, type Provider } from "@/lib/ai/json";
import { loadJson, personalPrompt } from "@/lib/prompts";
import { buildAnswerMessage, type AnswerData } from "./context";

export const Reply = z.strictObject({ answer: z.string().trim(), only_questions: z.boolean() });
export type Reply = z.infer<typeof Reply>;

export async function answer(
  data: AnswerData,
  transcript: string,
  opts: { provider?: Provider; model?: string; thinking?: JsonCall["thinking"] } = {},
): Promise<{ reply: Reply; usage: Usage; promptId: string }> {
  const prompt = await personalPrompt("answer.v7");
  // Flash-Lite thinks before it answers (medium). With its thinking off it was quick (~1 s) and right on one set of
  // data, but two more tasks in the list turned "what's due on Friday?" into "nothing" in most runs, and every change
  // to the layout moved the wrong answers elsewhere. Thinking: 2,550 of 2,550 runs right over 17 questions, 6 client
  // names and 5 data sizes, at ~2.2 s (evals, 2026-12-04). The larger models are right at their own default.
  const r = await generateJsonWithFallback(
    { system: prompt.body, user: buildAnswerMessage(data, transcript), schema: loadJson<object>("answer.v5.schema.json"), thinking: opts.thinking, liteThinking: "medium" },
    (text) => Reply.parse(JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""))),
    { provider: opts.provider, model: opts.model },
  );
  return { reply: r.value, usage: r.usage, promptId: prompt.id };
}

/** A recording that only asked questions, got an answer and proposes no changes needs no review. */
export const onlyAsked = (reply: Reply | undefined, changes: number) => Boolean(reply?.answer && reply.only_questions && changes === 0);
