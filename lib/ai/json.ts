// One structured-output call with Sakshi's fallback chain for on-the-fly LLM work:
// EXTRACT_MODEL (or the caller's `primary`, e.g. DEBRIEF_MODEL) -> EXTRACT_FALLBACK_MODEL -> Claude Haiku, the last
// resort, asked only when no Claude model came earlier in the chain. So a Gemini outage falls to Claude, and a Claude
// failure (or used-up credits) falls to Gemini.
// A model named claude-* goes to the Anthropic API, any other to Gemini.
// `parse` validates the output; invalid output also moves on to the next model.
// The owner's own account (his call, 2026-12-02): OWNER_MODEL first for every job, OWNER_DEBRIEF_MODEL for the debrief
// and its notes. Empty = the same models as everyone. Evals and tools run with no user, so they never see these.
import * as claude from "./claude";
import * as gemini from "./gemini";
import { Told } from "@/lib/oops";
import { currentUser } from "@/lib/request-user";
import type { Usage } from "./gemini";

const LAST_RESORT = "claude-haiku-5-5";

const forOwner = (name: "OWNER_MODEL" | "OWNER_DEBRIEF_MODEL") => (currentUser()?.owner && process.env[name]) || undefined;

/** The debrief's first model (extraction and the notes written from it). */
export const debriefModel = () => forOwner("OWNER_DEBRIEF_MODEL") || process.env.DEBRIEF_MODEL;

/**
 * `thinking`: the thinking level on whichever model answers, for calls where quality matters more than speed (default:
 * minimal on Flash-Lite and Haiku, low on the others). `liteThinking`: the level on Flash-Lite alone, for a job the
 * larger models already get right at their own default.
 */
type Thinking = "minimal" | "low" | "medium" | "high";
export type JsonCall = { system: string; user: string; schema: object; thinking?: Thinking; liteThinking?: Thinking };
/** "first": the first model only, no fallback (a screen that can't wait, or an eval of that model). */
export type Provider = "auto" | "first";

const isClaude = (model?: string) => Boolean(model?.startsWith("claude-"));

export async function generateJsonWithFallback<T>(
  call: JsonCall,
  parse: (text: string) => T,
  opts: { provider?: Provider; model?: string; primary?: string } = {},
): Promise<{ value: T; usage: Usage; fallbackFrom?: string }> {
  // `model` (evals, and callers with their own list) means that model only. An undefined model is Gemini's default.
  const chain = [opts.model || opts.primary || forOwner("OWNER_MODEL") || process.env.EXTRACT_MODEL || undefined];
  if (!opts.model && (opts.provider ?? "auto") === "auto") {
    if (process.env.EXTRACT_FALLBACK_MODEL) chain.push(process.env.EXTRACT_FALLBACK_MODEL);
    if (!chain.some(isClaude)) chain.push(LAST_RESORT);
  }

  const errors: string[] = [];
  for (const [i, model] of [...new Set(chain)].entries()) {
    const label = `${isClaude(model) ? "claude" : "gemini"}${i ? ` ${model}` : ""}`;
    try {
      const { text, usage } = await (isClaude(model) ? claude : gemini).generateJson({ ...call, model });
      return { value: parse(text), usage, fallbackFrom: errors.join(" | ") || undefined };
    } catch (e) {
      if (e instanceof Told) throw e;                          // a person's choice, their cap, or too much to read: no fallback
      errors.push(`${label}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500));
    }
  }
  throw new Error(errors.join(" | "));
}
