// Times the slow pipeline stages on a real audio file, to check the "3-minute debrief reaches review
// in < 60 s" target without the phone.
//   default: Gemini transcription + extraction in-process, seed projects as context (no database)
//   --db:    the real server path against Supabase: upload to Storage, entries row, processEntry()
//            (claim -> transcribe -> extract -> needs_review), then deletes the test entry and audio
// Run: npx tsx --env-file=.env tools/smoke-pipeline.ts .tmp/smoke/debrief.webm [--db]
// Make a test clip: Windows SAPI text-to-speech -> WAV, then
//   ffmpeg -i in.wav -ac 1 -c:a libopus -b:a 32k out.webm   (what Android Chrome records)
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { transcribe } from "@/lib/ai/gemini";
import { extract } from "@/lib/extraction/extract";
import type { Op } from "@/lib/extraction/schema";
import { processEntry } from "@/lib/pipeline/process-entry";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";

const mimeFor = (file: string) =>
  file.endsWith(".m4a") ? "audio/mp4" : file.endsWith(".wav") ? "audio/wav" : "audio/webm;codecs=opus";

function printOps(ops: Op[]) {
  for (const o of ops) {
    const when = `${o.due_date ? ` due ${o.due_date}` : ""}${o.occurred_on ? ` on ${o.occurred_on}` : ""}`;
    console.log(`  ${o.op.padEnd(15)} ${o.title || o.text}${when} [${o.confidence}]`);
  }
}

async function local(file: string) {
  const { projects } = JSON.parse(readFileSync("evals/fixtures/_context.json", "utf8"));
  const vocabulary = projects.flatMap((p: { name: string; aliases: string[] }) => [p.name, ...p.aliases]);
  const t0 = Date.now();
  const stt = await transcribe(readFileSync(file), mimeFor(file), vocabulary);
  if (!stt.text) throw new Error("No speech found in this recording");
  const t1 = Date.now();
  const ext = await extract({ now: new Date(), kind: "debrief", projects, openItems: [], notes: [], recentSummaries: [] }, stt.text);
  const t2 = Date.now();
  console.log(`--- transcript (${stt.text.split(/\s+/).length} words) ---\n${stt.text}\n`);
  console.log(`--- ${ext.extraction.ops.length} ops (${ext.usage.provider}/${ext.usage.model}) ---`);
  printOps(ext.extraction.ops);
  console.log(`summary: ${ext.extraction.summary}\nquestions: ${JSON.stringify(ext.extraction.questions)} energy: ${ext.extraction.energy}`);
  if (ext.fallbackFrom) console.log(`fallback: ${ext.fallbackFrom}`);
  console.log(`\ntranscribe ${t1 - t0} ms (${stt.usage.model}) + extract ${t2 - t1} ms = ${t2 - t0} ms (target < 60000 incl. upload)`);
}

async function viaDb(file: string) {
  const db = createAdminClient();
  const userId = await getOwnerId(db);
  const id = randomUUID();
  const path = `${userId}/${id}.webm`;
  const mime = mimeFor(file);
  try {
    const t0 = Date.now();
    const up = await db.storage.from("audio").upload(path, readFileSync(file), { contentType: mime.split(";")[0] });
    if (up.error) throw up.error;
    const ins = await db.from("entries").insert({
      id, user_id: userId, kind: "debrief", source: "voice", audio_path: path, audio_mime: mime,
    });
    if (ins.error) throw ins.error;
    const t1 = Date.now();
    await processEntry(id);
    const t2 = Date.now();

    const { data: e, error } = await db.from("entries")
      .select("status, error, attempts, entry_day, summary, extraction, models, prompt_versions").eq("id", id).single();
    if (error) throw error;
    console.log(`status: ${e.status}${e.error ? ` (${e.error})` : ""} · attempts ${e.attempts} · entry_day ${e.entry_day}`);
    console.log(`summary: ${e.summary}`);
    printOps(e.extraction?.ops ?? []);
    console.log(`models: ${JSON.stringify(e.models)}\nprompt_versions: ${JSON.stringify(e.prompt_versions)}`);
    console.log(`\nupload+insert ${t1 - t0} ms + process ${t2 - t1} ms = ${t2 - t0} ms (target < 60000)`);
    if (e.status !== "needs_review") process.exitCode = 1;
  } finally {
    await db.from("entries").delete().eq("id", id);
    await db.storage.from("audio").remove([path]);
    console.log("test entry and audio deleted");
  }
}

const file = process.argv[2];
if (!file) throw new Error("usage: smoke-pipeline.ts <audio file> [--db]");
(process.argv.includes("--db") ? viaDb(file) : local(file)).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
