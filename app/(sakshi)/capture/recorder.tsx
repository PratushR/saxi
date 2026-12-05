"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { SquareIcon } from "lucide-react";
import { Mark } from "@/components/mark/mark";
import { openMic, pickMime, type Mic } from "@/lib/capture/mic";
import { collect, NATIVE_MIME, nativeLevel, startNativeMic, stopNativeMic } from "@/lib/capture/native-mic";
import { addChunk, putPending, removePending, type Pending } from "@/lib/capture/store";
import { flushPending, setActiveRecording } from "@/lib/capture/upload";
import { hasAppMic } from "@/lib/native";

const PROMPTS = [
  "What got done?",
  "What got stuck, and on what?",
  "What did you promise someone?",
  "What's next?",
  "Anything decided?",
];

// The artifact's engravings, in a 260-unit box centred on 0,0 (witness.css styles them).
const xy = (r: number, deg: number) => {
  const t = (deg * Math.PI) / 180;
  return [+(r * Math.sin(t)).toFixed(1), +(-r * Math.cos(t)).toFixed(1)];
};
const at = (r: number, deg: number) => xy(r, deg).join(" ");
const TICKS = Array.from({ length: 72 }, (_, i) => (i % 6 ? `M${at(117, i * 5)}L${at(121, i * 5)}` : `M${at(112, i * 5)}L${at(124, i * 5)}`)).join("");
const TRACES = Array.from({ length: 8 }, (_, i) => 22.5 + i * 45);
const RING = "M0 -99A99 99 0 1 1 0 99A99 99 0 1 1 0 -99";
// "The witness, pure awareness, alone, beyond qualities" (Shvetashvatara Upanishad 6.11), engraved round the dial.
const VERSE = Array(5).fill("साक्षी चेता केवलो निर्गुणश्च").join(" ॥ ") + " ॥";
const vars = (v: Record<string, string | number>) => v as CSSProperties;

/** The voice's loudness (0–1), once a frame, for the artifact's glow. Returns a stop. Never in the recording's way. */
function listen(stream: MediaStream, on: (lvl: number) => void) {
  try {
    const ctx = new AudioContext();
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.fftSize);
    let raf = 0, lvl = 0;
    const tick = () => {
      an.getByteTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
      lvl += (Math.min(1, peak / 48) - lvl) * 0.25;
      on(lvl);
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => { cancelAnimationFrame(raf); on(0); void ctx.close(); };
  } catch {
    return () => {};
  }
}

/** The dial round the mark: static engravings, then the three rings that turn while recording. */
function Artifact() {
  return (
    <>
      <span className="wt-glow" />
      <svg viewBox="-130 -130 260 260" className="wt-l" style={vars({ "--i": 0 })} aria-hidden>
        <circle r={127} className="wt-line wt-draw" strokeOpacity={0.25} pathLength={1} />
        <circle r={110} className="wt-line wt-draw" strokeOpacity={0.35} pathLength={1} />
        <circle r={88} className="wt-line wt-draw" strokeOpacity={0.35} pathLength={1} />
        {[0, 90, 180, 270].map((d) => <rect key={d} x={-3} y={-91} width={6} height={6} className="wt-gem" transform={`rotate(${d}) rotate(45 0 -88)`} />)}
        {TRACES.map((d) => (
          <g key={d}>
            <path d={`M${at(60, d)}L${at(72, d)}`} className="wt-trace" />
            <circle cx={xy(74, d)[0]} cy={xy(74, d)[1]} r={1.8} className="wt-dot" />
          </g>
        ))}
        <circle r={58} className="wt-core" />
        <circle r={52} className="wt-fine" />
      </svg>
      <svg viewBox="-130 -130 260 260" className="wt-l wt-s1" style={vars({ "--i": 1 })} aria-hidden>
        <path d={TICKS} className="wt-ticks" />
      </svg>
      <svg viewBox="-130 -130 260 260" className="wt-l wt-s2" style={vars({ "--i": 2 })} aria-hidden>
        <path id="wt-ring" d={RING} fill="none" />
        <text className="wt-script" dominantBaseline="central"><textPath href="#wt-ring">{VERSE}</textPath></text>
      </svg>
      <svg viewBox="-130 -130 260 260" className="wt-l wt-s3" style={vars({ "--i": 3 })} aria-hidden>
        <circle r={80} className="wt-band" pathLength={100} />
      </svg>
      <span className="wt-mark"><Mark size={92} /></span>
    </>
  );
}

/**
 * The artifact is the mic: tap it to talk, tap it (or the stop button) to finish. Audio goes to IndexedDB every 5 s, so
 * a dead tab or a lost signal loses nothing. `children` shows under it while it isn't recording.
 */
export function Recorder({ kind, onSaved, children }: { kind: Pending["kind"]; onSaved: (id: string) => void; children?: ReactNode }) {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const art = useRef<HTMLButtonElement>(null);
  const stopRef = useRef<() => void>(() => {});
  const startRef = useRef<() => void>(() => {});
  const gone = useRef(false);                       // the screen closed mid-recording: save it, don't open its review
  const began = useRef(0);                          // when this recording started: the clock is read off it
  useEffect(() => { startRef.current = start; });
  // Leaving Witness while recording stops and keeps it (it used to go on recording, unseen, with the mic on).
  useEffect(() => {
    gone.current = false;
    return () => { gone.current = true; stopRef.current(); };
  }, []);

  useEffect(() => {
    if (!recording) return;
    // Not a count of ticks: inside the iPhone app the page sleeps while the phone is locked, and the recording goes on.
    const t = setInterval(() => setSeconds(Math.round((Date.now() - began.current) / 1000)), 1000);
    return () => clearInterval(t);
  }, [recording]);

  // The "Talk to Saxi" shortcut (app/manifest.ts) opens /capture?go=1: start recording as if tapped. Read here,
  // not on the server, because offline the service worker serves the stored /capture for any query.
  useEffect(() => {
    if (new URLSearchParams(location.search).get("go") !== "1") return;
    history.replaceState(null, "", location.pathname);        // a reload or Back doesn't start another one
    setTimeout(() => startRef.current(), 0);
  }, []);

  // Inside the iPhone app the app records, not the page: the page's microphone ends when Saxi leaves the screen
  // (lib/capture/native-mic.ts). The capture, its review and its upload are the same as below.
  async function startInApp() {
    const id = crypto.randomUUID();
    const startedAt = Date.now();
    const pending: Pending = { id, kind, source: "voice", state: "recording", createdAt: startedAt, mime: NATIVE_MIME };
    setActiveRecording(id);
    await putPending(pending);
    try {
      await startNativeMic(id);
    } catch (e) {
      setActiveRecording(null);
      await removePending(id);
      setError((e as { code?: unknown } | null)?.code === "DENIED"
        ? "Saxi needs the microphone. Allow it in the iPhone's Settings, under Saxi, or type instead."
        : "The recording didn't start. Try again in a moment.");
      return;
    }
    const meter = setInterval(() => void nativeLevel().then((lvl) => art.current?.style.setProperty("--lvl", lvl.toFixed(3))), 120);
    let stopping = false;
    stopRef.current = async () => {
      if (stopping) return;
      stopping = true;
      clearInterval(meter);
      art.current?.style.setProperty("--lvl", "0");
      // If this doesn't finish, the file stays in the app and the next upload round collects it (collectLeftovers).
      try { await collect(id, (await stopNativeMic()).bytes); } catch { /* collected later */ }
      await putPending({ ...pending, state: "ready", seconds: Math.round((Date.now() - startedAt) / 1000) });
      setActiveRecording(null);
      if (gone.current) return void flushPending();
      setRecording(false);
      onSaved(id);
    };
    began.current = startedAt;
    setSeconds(0);
    setRecording(true);
  }

  async function start() {
    setError(null);
    if (hasAppMic()) return startInApp();
    let mic: Mic;
    try {
      mic = await openMic();                       // survives the phone turning (lib/capture/mic.ts)
    } catch {
      setError("Saxi needs the microphone. Allow it in the browser settings, or type instead.");
      return;
    }
    const stream = mic.stream;
    const mimeType = pickMime();
    const rec = new MediaRecorder(stream, { ...(mimeType && { mimeType }), audioBitsPerSecond: 32000 });
    const id = crypto.randomUUID();
    const startedAt = Date.now();
    const pending: Pending = { id, kind, source: "voice", state: "recording", createdAt: startedAt, mime: rec.mimeType || mimeType };
    await putPending(pending);
    setActiveRecording(id);

    let seq = 0;
    let writes = Promise.resolve();
    rec.ondataavailable = (e) => {
      if (e.data.size) writes = writes.then(() => addChunk(id, seq++, e.data));
    };

    let wakeLock: WakeLockSentinel | null = null;
    navigator.wakeLock?.request("screen").then((w) => (wakeLock = w)).catch(() => {});
    const unlisten = listen(stream, (lvl) => art.current?.style.setProperty("--lvl", lvl.toFixed(3)));

    rec.onstop = async () => {
      unlisten();
      mic.close();
      wakeLock?.release().catch(() => {});
      await writes;                                                    // every chunk is on disk
      await putPending({ ...pending, state: "ready", seconds: Math.round((Date.now() - startedAt) / 1000) });
      setActiveRecording(null);
      if (gone.current) return void flushPending();                    // uploads; its card waits in Witness
      setRecording(false);
      onSaved(id);
    };

    stopRef.current = () => rec.state !== "inactive" && rec.stop();
    rec.start(5000);
    began.current = startedAt;
    setSeconds(0);
    setRecording(true);
  }

  const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
  const ss = String(seconds % 60).padStart(2, "0");
  const prompt = Math.floor(seconds / 8) % PROMPTS.length;

  return (
    <div className="flex flex-col items-center">
      <button ref={art} type="button" aria-label={recording ? "Stop recording" : "Start recording"}
        onClick={() => (recording ? stopRef.current() : start())} className={recording ? "wt-art is-on" : "wt-art"}>
        <Artifact />
      </button>
      <div className="mt-8 flex min-h-36 flex-col items-center gap-3 text-center">
        {recording ? (
          <>
            <p className="wt-time">{mm}:{ss}</p>
            <p key={prompt} className="an-rise text-[15px] text-muted-foreground">{PROMPTS[prompt]}</p>
            <button type="button" aria-label="Stop recording" onClick={() => stopRef.current()}
              className="mt-3 flex size-14 items-center justify-center rounded-full bg-live text-live-foreground transition-transform active:scale-95">
              <SquareIcon className="size-5" />
            </button>
          </>
        ) : (
          <>
            <p className="an-hud an-glitch text-[13px] text-brand">Tap to speak</p>
            {error && <p className="max-w-72 text-sm text-destructive">{error}</p>}
            {children}
          </>
        )}
      </div>
    </div>
  );
}
