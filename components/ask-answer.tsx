"use client";

import { useEffect, useRef, useState } from "react";
import { LoaderCircleIcon, MicIcon, SendIcon, SquareIcon, Volume2Icon } from "lucide-react";
import { useDictation } from "@/components/dictate-button";
import { MindfulLine } from "@/components/mindful";
import { formatClock } from "@/lib/time";
import { cn } from "@/lib/utils";
import { playNow, takeTurn } from "@/lib/voice-turns";

/**
 * The walkie-talkie (Upgrades A4): Saxi asks, out loud once and in writing, and he answers by voice or by typing.
 * `speakUrl` returns the questions as speech (WAV); `onSend` sends his answer and returns a problem, or null.
 * The goals interview (A10) asks through this too.
 */
export function AskAnswer({ questions, speakUrl, autoPlay = true, onSend, label = "Saxi asks" }: {
  questions: string[]; speakUrl?: string; autoPlay?: boolean; onSend: (text: string) => Promise<string | null>; label?: string;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [voice, setVoice] = useState<"loading" | "playing" | "ready" | "none">(speakUrl ? "loading" : "none");
  const audio = useRef<HTMLAudioElement | null>(null);
  const said = questions.join(" ");
  const dictation = useDictation({ onText: (t) => setText((v) => (v.trim() ? `${v.trim()} ${t}` : t)) });

  // Spoken once when the questions appear; the speaker button says them again.
  useEffect(() => {
    if (!speakUrl) return;
    let live = true;
    let url = "";
    const turn = takeTurn();   // after Saxi's answer, never over it
    fetch(speakUrl)
      .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(String(res.status)))))
      .then((blob) => {
        if (!live) return;
        url = URL.createObjectURL(blob);
        const a = new Audio(url);
        a.onpause = () => setVoice("ready");
        audio.current = a;
        setVoice("ready");
        if (!autoPlay) return turn.cancel();
        turn.play(a).then((played) => { if (played && live) setVoice("playing"); }, () => {});   // blocked by the browser: a tap plays it
      })
      .catch(() => { turn.cancel(); if (live) setVoice("none"); });
    return () => {
      live = false;
      turn.cancel();
      audio.current?.pause();
      if (url) URL.revokeObjectURL(url);
    };
  }, [speakUrl, said, autoPlay]);

  const replay = () => {
    const a = audio.current;
    if (!a) return;
    if (voice === "playing") { a.pause(); return setVoice("ready"); }
    a.currentTime = 0;
    playNow(a).then(() => setVoice("playing"), () => setVoice("ready"));
  };

  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setProblem(null);
    audio.current?.pause();
    const p = await onSend(text.trim()).catch((e: unknown) => (e instanceof Error ? e.message : "That didn't go through."));
    setBusy(false);
    if (p) setProblem(p);
    else setText("");
  };

  const rec = dictation.phase === "recording";
  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-primary/40 p-3" aria-label={label}>
      <div className="flex gap-3">
        {voice !== "none" && (
          <button type="button" onClick={replay} disabled={voice === "loading"} aria-label={voice === "playing" ? "Stop" : "Hear the questions again"}
            className="grid size-10 shrink-0 place-items-center rounded-full bg-muted text-foreground disabled:opacity-50">
            {voice === "loading" ? <LoaderCircleIcon className="size-4 animate-spin" /> : voice === "playing" ? <SquareIcon className="size-3.5" /> : <Volume2Icon className="size-4" />}
          </button>
        )}
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-muted-foreground" aria-label={`${label}, written by AI`}>{label}<span title="Written and spoken by AI" className="ml-1.5 rounded border px-1 text-[10px] font-semibold tracking-wide">AI</span></p>
          {questions.map((q) => <p key={q} className="leading-snug">{q}</p>)}
        </div>
      </div>
      <div className="flex items-end gap-2">
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={Math.min(5, Math.max(1, Math.ceil(text.length / 34)))}
          placeholder={rec ? "Listening…" : "Say or type your answer"} aria-label="Your answer"
          className="min-h-11 min-w-0 flex-1 resize-none rounded-xl bg-muted px-3 py-2.5 text-base outline-none placeholder:text-muted-foreground" />
        <button type="button" onClick={dictation.toggle} disabled={dictation.phase === "sending" || busy}
          aria-label={rec ? "Stop and put it in" : "Answer by voice"}
          className={cn("grid size-11 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground disabled:opacity-60", rec && "animate-pulse bg-live text-live-foreground")}>
          {rec ? <SquareIcon className="size-4 fill-current" /> : dictation.phase === "sending" ? <LoaderCircleIcon className="size-5 animate-spin" /> : <MicIcon className="size-5" />}
        </button>
        <button type="button" onClick={() => void send()} disabled={!text.trim() || busy || rec} aria-label="Send the answer"
          className="grid size-11 shrink-0 place-items-center rounded-xl bg-muted text-foreground disabled:opacity-40">
          {busy ? <LoaderCircleIcon className="size-5 animate-spin" /> : <SendIcon className="size-5" />}
        </button>
      </div>
      {rec && <p className="text-sm text-muted-foreground">Listening… <span className="font-mono tabular-nums">{formatClock(dictation.seconds)}</span></p>}
      {dictation.phase === "sending" && <p className="text-sm text-muted-foreground"><MindfulLine /></p>}
      {dictation.message && (
        <p role="status" className="text-sm text-muted-foreground">
          {dictation.message}{dictation.kept && <> · <button type="button" className="underline" onClick={dictation.retry}>Retry</button></>}
        </p>
      )}
      {problem && <p role="alert" className="text-sm text-muted-foreground">{problem}</p>}
    </section>
  );
}
