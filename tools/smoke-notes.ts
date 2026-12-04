// Voice-note learning end to end, signed in as the owner, through the running app (npm run build && npx next start):
//   1. /api/notes/learn on a sample fix ("key vo" → "Kyvo") → the judge keeps it → it lands in the voice profile
//   2. the cleanup pass on a raw transcript with the misheard words, before and after learning
//   3. with an audio file: /api/transcribe?cleanup=1 → raw vs cleaned text and timings
// It touches the live voice profile, so it puts settings.vocabulary and settings.corrections back as they were.
// About 4 Gemini calls per run (fractions of a cent).
// Run: npx tsx --env-file=.env tools/smoke-notes.ts [.tmp/smoke/debrief.webm]
import { readFileSync } from "node:fs";
import { cleanup } from "@/lib/ai/cleanup";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";
import { ownerCookies } from "./owner-session";

const BASE = process.env.APP_URL ?? "http://localhost:3000";
const RAW = "um so I demoed key vo to the client and uh they want key vo on their phones by friday";

async function main() {
  const admin = createAdminClient();
  const userId = await getOwnerId(admin);
  const profile = async () => (await admin.from("settings").select("vocabulary, corrections").eq("user_id", userId).single()).data!;
  const before = await profile();
  const cookie = (await ownerCookies()).map((c) => `${c.name}=${c.value}`).join("; ");

  try {
    const plain = await cleanup(RAW, before.vocabulary, before.corrections);
    console.log(`cleanup before learning: ${plain.text}`);

    const t0 = Date.now();
    const res = await fetch(`${BASE}/api/notes/learn`, {
      method: "POST", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ before: "I demoed key vo to the client", after: "I demoed Kyvo to the client" }),
    });
    const learned = await res.json();
    if (!res.ok) throw new Error(`learn: ${res.status} ${learned.error ?? ""}`);
    console.log(`learned in ${Date.now() - t0} ms: ${JSON.stringify(learned.fixes)} (${learned.usage?.model})`);

    const after = await profile();
    console.log(`profile now has Kyvo: ${after.vocabulary.includes("Kyvo") ? "yes" : "NO"} · correction: ${after.corrections.includes("key vo => Kyvo") ? "yes" : "NO"}`);
    const fixed = await cleanup(RAW, after.vocabulary, after.corrections);
    console.log(`cleanup after learning:  ${fixed.text}`);
    console.log(`uses the learned spelling: ${/\bKyvo\b/.test(fixed.text) ? "yes" : "NO"}`);

    const file = process.argv[2];
    if (file) {
      const t1 = Date.now();
      const r = await fetch(`${BASE}/api/transcribe?cleanup=1`, {
        method: "POST", headers: { cookie, "content-type": file.endsWith(".wav") ? "audio/wav" : "audio/webm" }, body: readFileSync(file),
      });
      const json = await r.json();
      if (!r.ok) throw new Error(`transcribe: ${r.status} ${json.error ?? ""}`);
      console.log(`\ntranscribe + cleanup in ${Date.now() - t1} ms (stt ${json.models?.stt?.ms} ms, cleanup ${json.models?.cleanup?.ms} ms)`);
      console.log(`raw:     ${json.raw.slice(0, 300)}…`);
      console.log(`cleaned: ${json.text.slice(0, 300)}…`);
    }
  } finally {
    await admin.from("settings").update({ vocabulary: before.vocabulary, corrections: before.corrections }).eq("user_id", userId);
    console.log("\nvoice profile restored");
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
