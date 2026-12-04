// Claude (the Anthropic API, paid from Max's monthly credits). The same generateJson shape as gemini.ts, so
// lib/ai/json.ts can put either first by model name. Structured outputs hold the reply to the prompt's schema; the
// caller still validates it with Zod. A refusal or a cut-off reply throws, so the chain moves on to Gemini.
// ponytail: no prompt caching; calls for one person are minutes apart, past the 5-minute cache. Add it for night
// runs in batches if the bill says so.
import Anthropic from "@anthropic-ai/sdk";
import { Told } from "@/lib/oops";
import { spend } from "@/lib/usage";
import { MAX_PROMPT, textUnits, type Usage } from "./gemini";

let client: Anthropic | null = null;
const ai = () => (client ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 180_000 }));

type Thinking = "minimal" | "low" | "medium" | "high";

/** Structured outputs need every object closed (additionalProperties: false); the prompts' schemas leave it out. */
export function closed(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(closed);
  if (!schema || typeof schema !== "object") return schema;
  const o = Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, closed(v)]));
  return o.type === "object" ? { ...o, additionalProperties: false } : o;
}

/** "minimal" = thinking off where the model allows it (Opus 5.5 always thinks; low effort keeps it short). */
const thinkingOff = (model: string) =>
  model.includes("haiku") ? { type: "disabled" as const } : model.includes("sonnet") ? { type: "between_tools" as const } : undefined;

export async function generateJson(opts: {
  system: string; user: string; schema: object; model?: string; thinking?: Thinking;
}): Promise<{ text: string; usage: Usage }> {
  const chars = opts.system.length + opts.user.length;
  if (chars > MAX_PROMPT) throw new Told("That's more than Saxi can read at once.");
  await spend("ai", textUnits(chars));
  const model = opts.model ?? "claude-haiku-5-5";
  const level = opts.thinking ?? (model.includes("haiku") ? "minimal" : "low");
  const off = level === "minimal" ? thinkingOff(model) : undefined;
  const started = Date.now();
  const res = await ai().messages.stream({
    model,
    max_tokens: 64_000,
    system: opts.system,
    messages: [{ role: "user", content: opts.user }],
    ...(off && { thinking: off }),
    output_config: {
      effort: level === "minimal" ? "low" : level,
      format: { type: "json_schema", schema: closed(opts.schema) as Record<string, unknown> },
    },
  }).finalMessage();
  if (res.stop_reason === "refusal" || res.stop_reason === "max_tokens") throw new Error(`Claude stopped: ${res.stop_reason}`);
  const thought = res.usage.output_tokens_details?.thinking_tokens ?? 0;
  return {
    text: res.content.map((b) => (b.type === "text" ? b.text : "")).join(""),
    usage: {
      provider: "claude", model, ms: Date.now() - started,
      input_tokens: res.usage.input_tokens, output_tokens: res.usage.output_tokens - thought, thought_tokens: thought || undefined,
    },
  };
}
