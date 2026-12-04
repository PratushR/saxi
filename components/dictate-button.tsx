"use client";

import { useEffect, useRef, useState } from "react";
import { LoaderCircleIcon, MicIcon, SquareIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MindfulLine } from "@/components/mindful";
import { openMic, pickMime, type Mic } from "@/lib/capture/mic";
import { formatClock } from "@/lib/time";
import { cn } from "@/lib/utils";

const MAX_SECONDS = 10 * 60;                  // keeps the upload far below Vercel's 4.5 MB request limit

/**
 * Tap, talk, tap: the words come back as text through /api/transcribe (gemini-3.5-transcribe with his
 * project names). If the request doesn't go through, the recording is kept in memory for Retry.
 * `cleanup` runs the voice-note cleanup pass. Screens with their own mic button use the hook directly.
 */
export function useDictation({ onText, cleanup = false }: { onText: (text: string) => void; cleanup?: boolean }) {
  const [phase, setPhase] = useState<"idle" | "recording" | "sending">("idle");
  const [seconds, setSeconds] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [kept, setKept] = useState<Blob | null>(null);           // the last recording, until it goes through
  const stop = useRef<() => void>(() => {});
  const latest = useRef(onText);               // the words land in what's on screen now, not when recording began
  useEffect(() => { latest.current = onText; });

  useEffect(() => {
    if (phase !== "recording") return;
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [phase]);
  useEffect(() => {
    if (phase === "recording" && seconds >= MAX_SECONDS) stop.current();
  }, [phase, seconds]);
  useEffect(() => () => stop.current(), []);   // never leave the mic on when the dialog closes

  async function send(blob: Blob) {
    setPhase("sending");
    setMessage(null);
    try {
      const res = await fetch(cleanup ? "/api/transcribe?cleanup=1" : "/api/transcribe", {
        method: "POST", headers: { "content-type": blob.type }, body: blob,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      setKept(null);
      const text: string = json.text || json.raw || "";           // with cleanup, text is "" when it found only filler
      if (text) latest.current(text);
      else setMessage("Nothing was picked up. Try again a little closer to the mic.");
    } catch (e) {
      setKept(blob);
      setMessage(`Didn't go through${e instanceof Error && e.message ? `: ${e.message}` : ""}`);
    } finally {
      setPhase("idle");
    }
  }

  async function start() {
    setMessage(null);
    let mic: Mic;
    try {
      mic = await openMic();                    // survives the phone turning (lib/capture/mic.ts)
    } catch {
      setMessage("The microphone is blocked. Allow it in the browser settings, or type instead.");
      return;
    }
    const mimeType = pickMime();
    const rec = new MediaRecorder(mic.stream, { ...(mimeType && { mimeType }), audioBitsPerSecond: 32000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    rec.onstop = () => {
      mic.close();
      void send(new Blob(chunks, { type: rec.mimeType || mimeType || "audio/webm" }));
    };
    stop.current = () => rec.state !== "inactive" && rec.stop();
    rec.start();
    setSeconds(0);
    setPhase("recording");
  }

  const toggle = () => (phase === "recording" ? stop.current() : start());
  const retry = () => kept && send(kept);
  return { phase, seconds, message, kept: kept !== null, toggle, retry, dismiss: () => setMessage(null) };
}

/** The mic as a button: `fab` is the big purple mic (placed by `className`/`style`), with its messages floating above it. */
export function DictateButton({ onText, cleanup = false, fab = false, className, style }: {
  onText: (text: string) => void; cleanup?: boolean; fab?: boolean; className?: string; style?: React.CSSProperties;
}) {
  const { phase, seconds, message, kept, toggle, retry, dismiss } = useDictation({ onText, cleanup });

  if (fab) {
    const bubble = phase === "recording"
      ? <>Listening… <span className="font-mono tabular-nums">{formatClock(seconds)}</span> · tap ■ to put it in</>
      : phase === "sending" ? <MindfulLine /> : message;
    return (
      <div className={cn("flex flex-col items-end gap-2", className)} style={style}>
        {bubble && (
          <p role="status" className="flex w-max max-w-[calc(100vw-2rem)] items-center gap-3 rounded-md bg-foreground px-3 py-2 text-sm text-background shadow-lg">
            <span>{bubble}</span>
            {kept && phase === "idle" && <button type="button" className="font-medium underline" onClick={retry}>Retry</button>}
            {phase === "idle" && <button type="button" aria-label="Dismiss" onClick={dismiss}>✕</button>}
          </p>
        )}
        {/* preventDefault on mousedown: the text field keeps focus, so the keyboard and the cursor stay put */}
        <button type="button" disabled={phase === "sending"} onMouseDown={(e) => e.preventDefault()} onClick={toggle}
          aria-label={phase === "recording" ? "Stop and insert" : phase === "sending" ? "Transcribing" : "Dictate at the cursor"}
          className={cn("grid size-14 place-items-center rounded-2xl bg-primary text-primary-foreground shadow-lg shadow-primary/30 disabled:opacity-70",
            phase === "recording" && "animate-pulse bg-live text-live-foreground")}>
          {phase === "recording" ? <SquareIcon className="size-6 fill-current" />
            : phase === "sending" ? <LoaderCircleIcon className="size-7 animate-spin" /> : <MicIcon className="size-7" />}
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-3">
        <Button type="button" variant="outline" disabled={phase === "sending"} onClick={toggle}>
          {phase === "recording" ? <SquareIcon /> : <MicIcon />}
          {phase === "recording" ? "Stop and transcribe" : phase === "sending" ? <MindfulLine /> : "Dictate"}
        </Button>
        {phase === "recording" && <span className="font-mono text-sm tabular-nums text-muted-foreground">{formatClock(seconds)}</span>}
        {kept && phase === "idle" && (
          <Button type="button" variant="ghost" size="sm" onClick={retry}>Retry</Button>
        )}
      </div>
      {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
    </div>
  );
}
