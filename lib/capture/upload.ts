// Moves saved captures from the phone to the server: audio to Storage first, then the entries row,
// then kicks off processing. Runs on stop, on the `online` event, and whenever the app opens or resumes.
import { createClient } from "@/lib/supabase/client";
import { getAudio, listPending, removePending, type Pending } from "./store";
import { isDeviceUser } from "@/lib/device-user";
import { hasAppMic } from "@/lib/native";
import { collectLeftovers } from "./native-mic";

let activeRecording: string | null = null;
let running: Promise<string[]> | null = null;

/** The recording in progress must not be uploaded half-done. */
export function setActiveRecording(id: string | null) {
  activeRecording = id;
}

const extFor = (mime: string) =>
  mime.includes("mp4") || mime.includes("m4a") ? "m4a" : mime.includes("aac") ? "aac" : mime.includes("ogg") ? "ogg" : "webm";

async function uploadOne(supabase: ReturnType<typeof createClient>, userId: string, p: Pending): Promise<boolean> {
  let row: Record<string, unknown>;
  if (p.source === "voice") {
    const mime = p.mime || "audio/webm";
    const audio = await getAudio(p.id, mime);
    if (audio.size === 0) {                               // nothing was captured
      await removePending(p.id);
      return false;
    }
    const path = `${userId}/${p.id}.${extFor(mime)}`;
    const up = await supabase.storage.from("audio").upload(path, audio, { upsert: true, contentType: mime.split(";")[0] });
    if (up.error) throw up.error;
    row = { audio_path: path, audio_mime: mime, audio_seconds: p.seconds ?? null };
  } else {
    row = { transcript: p.text };
  }

  const ins = await supabase
    .from("entries")
    // created_at = when he spoke, so "tomorrow" in an offline recording resolves against that moment.
    .upsert(
      { id: p.id, kind: p.kind, source: p.source, created_at: new Date(p.createdAt).toISOString(), ...row },
      { onConflict: "id", ignoreDuplicates: true },
    );
  if (ins.error) throw ins.error;

  // 202 = started; 409 = already processing or done. Either way the server has it.
  const res = await fetch(`/api/entries/${p.id}/process`, { method: "POST" });
  if (!res.ok && res.status !== 409) throw new Error(`process ${res.status}`);
  await removePending(p.id);
  return true;
}

/** Upload everything waiting on the phone. Returns the ids that reached the server. */
export function flushPending(): Promise<string[]> {
  running ??= (async () => {
    const sent: string[] = [];
    try {
      if (!navigator.onLine) return sent;
      const supabase = createClient();
      const { data } = await supabase.auth.getSession();
      const userId = data.session?.user.id;
      if (!userId || !isDeviceUser(userId)) return sent;
      // Inside the iPhone app a recording is the app's file until it is collected: one cut short (the app was closed,
      // the page reloaded) joins its capture here, before the captures are looked at.
      if (hasAppMic()) await collectLeftovers(activeRecording).catch(() => {});
      for (const p of await listPending()) {
        if (p.id === activeRecording) continue;          // still recording; an interrupted one counts as ready
        // throws on network trouble: stop here, retry on the next trigger
        if (await uploadOne(supabase, userId, p)) sent.push(p.id);
      }
    } catch (e) {
      console.warn("upload paused, will retry", e);
    } finally {
      running = null;
    }
    return sent;
  })();
  return running;
}
