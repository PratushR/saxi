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
  const r = await generateJsonWithFallback(
    { system: prompt.body, user: buildAnswerMessage(data, transcript), schema: loadJson<object>("answer.v5.schema.json"), thinking: opts.thinking },
    (text) => Reply.parse(JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""))),
    { provider: opts.provider, model: opts.model },
  );
  return { reply: r.value, usage: r.usage, promptId: prompt.id };
}

/** A recording that only asked questions, got an answer and proposes no changes needs no review. */
export const onlyAsked = (reply: Reply | undefined, changes: number) => Boolean(reply?.answer && reply.only_questions && changes === 0);
