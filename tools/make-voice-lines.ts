// Saxi's fixed spoken lines, made once in her voice (Gemini TTS, lib/ai/gemini.ts VOICE) and served from public/voice/,
// so a line everyone hears costs nothing per person. Needs ffmpeg (WAV → MP3, ~10× smaller; plays in every browser).
// Run: npx tsx --env-file=.env tools/make-voice-lines.ts
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { speak } from "@/lib/ai/gemini";

const LINES: Record<string, string> = {
  // After a debrief in a trial's last 3 days (app/(sakshi)/entries/[id]/page.tsx, lib/trial.ts).
  "trial-ending": "One more thing. Your trial ends soon. To keep me going, just reply to the email from Saxi.",
};

async function main() {
  const out = resolve("public", "voice");
  mkdirSync(out, { recursive: true });
  for (const [name, text] of Object.entries(LINES)) {
    const { wav } = await speak(text);
    const tmp = join(out, `${name}.wav`);
    writeFileSync(tmp, wav);
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", tmp, "-codec:a", "libmp3lame", "-b:a", "48k", join(out, `${name}.mp3`)]);
    rmSync(tmp);
    console.log(`public/voice/${name}.mp3`);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
