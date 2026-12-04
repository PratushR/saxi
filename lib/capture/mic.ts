// The microphone for every recorder in the app (the Witness mic, the Notes mic, dictation). His bug, 31 Oct: "when
// the mic is on and recording, and if the phone gets tilted from portrait to landscape, the recording got
// disconnected". Turning an Android phone can hand the audio to another mic, which ends the mic's track; a
// MediaRecorder on that track then stops by itself, mid-sentence. So recorders record a Web Audio destination
// instead: the mic is plugged into it, and when its track ends the mic is asked for again and plugged back in. The
// recording never sees the change, and stays one file.

/** The format every recorder asks for: Android Chrome and iOS 18.4+ record WebM/Opus; older iOS records MP4/AAC. */
export const pickMime = () =>
  ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t)) ?? "";

export type Mic = {
  /** What to record: lasts until close(), whatever the mic does underneath. */
  stream: MediaStream;
  /** Lets the mic go (the browser's mic light turns off). */
  close: () => void;
  /** How many times the mic ended and was plugged back in (for checks). */
  replugs: () => number;
};

const ask = () => navigator.mediaDevices.getUserMedia({ audio: true });
const RETRIES = 6;                                        // ~3 s of asking again before the gap stays silent
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Opens the mic. Throws when it's blocked (the caller says so). Falls back to the plain mic, as before, when Web
 * Audio won't run here (no AudioContext, or one that stays suspended without a tap, as on the "Talk to Saxi"
 * shortcut), because a suspended context would record silence.
 */
export async function openMic(): Promise<Mic> {
  const first = await ask();
  const plain: Mic = { stream: first, close: () => first.getTracks().forEach((t) => t.stop()), replugs: () => 0 };
  let ctx: AudioContext;
  try {
    ctx = new AudioContext();
  } catch {
    return plain;
  }
  if (ctx.state !== "running") await Promise.race([ctx.resume().catch(() => {}), sleep(500)]);
  if (ctx.state !== "running") {
    void ctx.close().catch(() => {});
    return plain;
  }

  const out = ctx.createMediaStreamDestination();
  out.channelCount = 1;                                    // a voice: one channel, all the bits for it
  let mic = first;
  let source: MediaStreamAudioSourceNode | null = null;
  let closed = false;
  let replugs = 0;

  const plug = (stream: MediaStream) => {
    mic = stream;
    source = ctx.createMediaStreamSource(stream);
    source.connect(out);
    for (const t of stream.getAudioTracks()) t.addEventListener("ended", () => void replug(), { once: true });
  };
  const replug = async () => {
    if (closed) return;
    source?.disconnect();
    source = null;
    for (let i = 0; i < RETRIES && !closed; i++) {
      try {
        const next = await ask();
        if (closed) return next.getTracks().forEach((t) => t.stop());
        replugs++;
        return plug(next);
      } catch {
        await sleep(500);                                  // the mic is between owners: ask again shortly
      }
    }
  };
  // A call or another app can suspend the context; it would record silence until resumed.
  ctx.addEventListener("statechange", () => { if (!closed && ctx.state !== "running" && ctx.state !== "closed") void ctx.resume().catch(() => {}); });
  plug(first);

  return {
    stream: out.stream,
    close: () => {
      closed = true;
      source?.disconnect();
      mic.getTracks().forEach((t) => t.stop());
      void ctx.close().catch(() => {});
    },
    replugs: () => replugs,
  };
}
