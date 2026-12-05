// The Witness mic inside the iPhone app (mobile/, SaxiMicPlugin in CapacitorView.swift). The web view's own microphone
// ends the second Saxi leaves the screen, so inside the app the recording is the app's: it goes on with the phone
// locked, as a file the app keeps until this page has collected it. Collected, it sits in the same phone-side store as
// a web recording (store.ts) and goes up the same way (upload.ts).
import { z } from "zod";
import { native } from "@/lib/native";
import { addChunk, clearChunks, listPending } from "./store";

/** What the app records: AAC as ADTS, playable up to wherever it was cut off. */
export const NATIVE_MIME = "audio/aac";
const PIECE = 384 * 1024;                                     // bytes per trip over the bridge (as base64)

/** Asks for the microphone the first time, then records. Rejects with code "DENIED" when it is off for Saxi. */
export const startNativeMic = (id: string) => native("SaxiMic", "start", { id });

/** The voice's loudness, 0 to 1; 0 when the app doesn't answer. */
export const nativeLevel = (): Promise<number> =>
  native("SaxiMic", "level").then((r) => z.object({ level: z.number() }).parse(r).level).catch(() => 0);

/** Ends the recording. The file stays in the app until collect() has it. */
export const stopNativeMic = async () => z.object({ id: z.string(), bytes: z.number() }).parse(await native("SaxiMic", "stop"));

/** Moves a recording from the app's files into the phone-side store, then deletes the file. Safe to run again. */
export async function collect(id: string, bytes: number) {
  await clearChunks(id);                                      // a collect that was cut short left pieces behind
  for (let offset = 0, seq = 0; offset < bytes; offset += PIECE, seq++) {
    const { data } = z.object({ data: z.string() }).parse(await native("SaxiMic", "read", { id, offset, length: PIECE }));
    await addChunk(id, seq, new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: NATIVE_MIME }));
  }
  await native("SaxiMic", "discard", { id });
}

/**
 * Recordings the app still holds: it was closed mid-recording, the page was reloaded under it, or a collect didn't
 * finish. One whose capture is still waiting here is collected; any other is deleted (nobody is waiting for it).
 * `active` is the recording this page is making right now, which is left alone.
 */
export async function collectLeftovers(active: string | null) {
  const { recordings } = z.object({ recordings: z.array(z.object({ id: z.string(), bytes: z.number() })) })
    .parse(await native("SaxiMic", "leftovers", active ? { except: active } : {}));
  if (!recordings.length) return;
  const waiting = new Set((await listPending()).map((p) => p.id));
  for (const r of recordings) {
    if (waiting.has(r.id) && r.bytes > 0) await collect(r.id, r.bytes);
    else await native("SaxiMic", "discard", { id: r.id });
  }
}
