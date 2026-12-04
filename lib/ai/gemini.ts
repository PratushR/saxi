// Gemini (free tier). Transcription uses the dedicated speech-to-text model; JSON generation uses
// the Interactions API with a response schema and store: false so nothing is kept server-side.
import { GoogleGenAI } from "@google/genai";
import { Told } from "@/lib/oops";
import { currentUser } from "@/lib/request-user";
import { spend } from "@/lib/usage";

let client: GoogleGenAI | null = null;
const ai = () => (client ??= new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }));

/** thought_tokens: thinking, billed at the output rate and not part of output_tokens. */
export type Usage = { provider: string; model: string; ms: number; input_tokens?: number; output_tokens?: number; thought_tokens?: number };

// The whole request is capped at 20 MB and base64 adds ~33%, so larger audio goes via the Files API.
const INLINE_LIMIT = 14 * 1024 * 1024;

// One call's size, in ordinary calls (lib/usage.ts spend). A minute of talking is ~0.5 MB and the largest recording so
// far is 3 MB; a debrief's prompt with 300 notes in it is a few hundred thousand characters.
const AUDIO_UNIT = 5 * 1024 * 1024;
const TEXT_UNIT = 200_000;
export const MAX_PROMPT = 3_000_000;                               // characters; past this nothing is sent
const MAX_SPEECH = 4_000;                                     // characters read aloud at most
/** How many ordinary calls a prompt of this many characters counts as. */
export const textUnits = (chars: number) => Math.max(1, Math.ceil(chars / TEXT_UNIT));

/** MediaRecorder types carry codec params; Gemini lists audio/webm and audio/m4a (not audio/mp4). */
export function geminiMime(mime: string): string {
  const base = mime.split(";")[0].trim().toLowerCase();
  return base === "audio/mp4" || base === "audio/x-m4a" ? "audio/m4a" : base;
}

export async function transcribe(audio: Buffer, mime: string, vocabulary: string[]): Promise<{ text: string; usage: Usage }> {
  await spend("stt", audio.length / AUDIO_UNIT);
  const model = process.env.STT_MODEL ?? "gemini-3.5-transcribe";
  const mimeType = geminiMime(mime);
  // The owner speaks Indian English with Hindi words; everyone else gets the model's own language detection.
  const languageCodes = currentUser()?.owner === false ? undefined : ["en-IN"];
  const started = Date.now();

  let part: { inlineData: { data: string; mimeType: string } } | { fileData: { fileUri: string; mimeType: string } };
  let uploadedName: string | undefined;
  if (audio.length <= INLINE_LIMIT) {
    part = { inlineData: { data: audio.toString("base64"), mimeType } };
  } else {
    const file = await ai().files.upload({ file: new Blob([new Uint8Array(audio)], { type: mimeType }), config: { mimeType } });
    uploadedName = file.name;
    part = { fileData: { fileUri: file.uri!, mimeType } };
  }

  try {
    const res = await ai().models.generateContent({
      model,
      contents: [{ role: "user", parts: [part] }],
      config: {
        audioTranscriptionConfig: {
          ...(languageCodes && { languageCodes }),         // en-IN: mostly English; Hindi words stay in Latin script
          customVocabulary: vocabulary.slice(0, 100),    // ~100 terms gives the best results
        },
      },
    });
    // The transcribe model returns its text in audioTranscription parts, not plain text parts.
    const parts = res.candidates?.[0]?.content?.parts ?? [];
    const text = parts.map((p) => p.audioTranscription?.text ?? p.text ?? "").join(" ").replace(/\s+/g, " ").trim();
    return {                                             // "" = no speech; each caller decides what that means
      text,
      usage: {
        provider: "gemini", model, ms: Date.now() - started,
        input_tokens: res.usageMetadata?.promptTokenCount, output_tokens: res.usageMetadata?.candidatesTokenCount,
        thought_tokens: res.usageMetadata?.thoughtsTokenCount,
      },
    };
  } finally {
    if (uploadedName) await ai().files.delete({ name: uploadedName }).catch(() => {});
  }
}

/** How Sakshi sounds: one voice and delivery for every reply (Aoede, Pratush's pick). TTS_VOICE overrides the voice. */
export const VOICE = { name: process.env.TTS_VOICE ?? "Aoede", style: "warm, calm and clear, at an easy pace" };

/** Text read aloud by Gemini TTS, as a WAV file (24 kHz mono). */
export async function speak(text: string, voice = VOICE.name, language?: string): Promise<{ wav: Buffer; usage: Usage }> {
  await spend("ai");
  text = text.slice(0, MAX_SPEECH);
  const model = process.env.TTS_MODEL ?? "gemini-3.8-flash-lite-tts";
  const started = Date.now();
  const res = await ai().interactions.create({
    model,
    store: false,
    input: [{ type: "user_input", content: [{ type: "text", text, annotations: [{ type: "speech_metadata", style: VOICE.style }] }] }],
    response_format: { type: "audio", mime_type: "audio/wav" },
    generation_config: { speech_config: [{ voice, ...(language && { language }) }] },
  });
  const data = (res as { output_audio?: { data?: string } }).output_audio?.data;
  if (!data) throw new Error("No audio came back");
  return { wav: Buffer.from(data, "base64"), usage: { provider: "gemini", model, ms: Date.now() - started } };
}

/** One structured-output call. Returns the raw JSON text; the caller validates it. */
export async function generateJson(opts: {
  system: string; user: string; schema: object; model?: string; thinking?: "minimal" | "low" | "medium" | "high";
  liteThinking?: "minimal" | "low" | "medium" | "high";
}): Promise<{ text: string; usage: Usage }> {
  const chars = opts.system.length + opts.user.length;
  if (chars > MAX_PROMPT) throw new Told("That's more than Saxi can read at once.");
  await spend("ai", textUnits(chars));
  const model = opts.model ?? process.env.EXTRACT_MODEL ?? "gemini-3.5-flash-lite";
  const started = Date.now();
  const res = await ai().interactions.create({
    model,
    store: false,
    system_instruction: opts.system,
    input: opts.user,
    generation_config: { thinking_level: opts.thinking ?? (model.includes("flash-lite") ? opts.liteThinking ?? "minimal" : "low") },
    response_format: { type: "text", mime_type: "application/json", schema: opts.schema as Record<string, unknown> },
  });
  const usage = (res as { usage?: { total_input_tokens?: number; total_output_tokens?: number; total_thought_tokens?: number } }).usage;
  return {
    text: res.output_text ?? "",
    usage: {
      provider: "gemini", model, ms: Date.now() - started,
      input_tokens: usage?.total_input_tokens, output_tokens: usage?.total_output_tokens,
      thought_tokens: usage?.total_thought_tokens,
    },
  };
}
