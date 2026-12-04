// Voice notes: the raw transcript → clean text (filler, "scratch that", lists, known mishearings).
// Same rules as the voice-dictation skill. One call (Gemini; OWNER_MODEL on his account); if it doesn't go through, the raw
// transcript is used, because raw beats nothing and a second model is too slow to wait for here.
import { z } from "zod";
import { generateJsonWithFallback } from "./json";
import { loadJson, loadPrompt } from "@/lib/prompts";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const Cleaned = z.strictObject({ text: z.string() });

export async function cleanup(raw: string, vocabulary: string[], corrections: string[]) {
  const prompt = loadPrompt("cleanup.v1");
  // Only the corrections whose misheard words occur in this text: fewer chances to rewrite correct words.
  const fixes = corrections.filter((c) => new RegExp(`\\b${esc(c.split(" => ")[0])}\\b`, "i").test(raw));
  const system = `${prompt.body}\n\nDictionary (use these exact spellings): ${vocabulary.join(", ")}\n`
    + `Known mishearings (heard => meant). Replace only if the words as heard make no sense in the sentence:\n${fixes.join("\n")}`;
  try {
    const { value, usage } = await generateJsonWithFallback(
      { system, user: `<transcript>\n${raw}\n</transcript>`, schema: loadJson<object>("cleanup.v1.schema.json") },
      (text) => Cleaned.parse(JSON.parse(text)),
      { provider: "first" },
    );
    const text = value.text.replace(/<\/?transcript>/g, "").trim();
    const answered = text.length > 2 * raw.length + 40;              // the model answered instead of cleaning
    return { text: answered ? raw : text, usage: { ...usage, prompt: prompt.id, ...(answered && { kept_raw: true }) } };
  } catch (e) {
    return { text: raw, usage: { prompt: prompt.id, error: e instanceof Error ? e.message : String(e) } };
  }
}
