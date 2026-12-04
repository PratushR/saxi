"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeftIcon, Volume2Icon, VolumeXIcon, XIcon } from "lucide-react";
import {
  blockMs, debrief, density, presence, readerBlocks, START_WPM, startFlow, step, wordMs, type Debrief, type Flow,
} from "@/lib/notes/reader";
import { cn } from "@/lib/utils";

// His pace, the last session's, the sound switch and his taps so far, kept on this device (per-device conveniences,
// so localStorage).
const PACE = "saxi:reader-wpm";
const LAST = "saxi:reader-last";
const SOUND = "saxi:reader-sound";
const TAPS = "saxi:reader-taps";
const HINT_TAPS = 9;                                           // "tap to flow" shows until he's tapped this often (his ask)
const load = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const keep = (key: string, v: string | number) => { try { localStorage.setItem(key, String(v)); } catch { /* private window */ } };

// The streamer's soft mechanical tick, and its C-E-G-C chime at the end. Never in the reading's way.
let audio: AudioContext | null = null;
function tick(freq: number, seconds: number) {
  try {
    audio ??= new AudioContext();
    const o = audio.createOscillator(), g = audio.createGain();
    o.type = "triangle";
    o.frequency.setValueAtTime(freq, audio.currentTime);
    g.gain.setValueAtTime(0.02, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + seconds);
    o.connect(g).connect(audio.destination);
    o.start();
    o.stop(audio.currentTime + seconds);
  } catch { /* no audio: silent */ }
}
const chime = () => [523.25, 659.25, 783.99, 1046.5].forEach((f, k) => setTimeout(() => tick(f, k === 3 ? 0.18 : 0.1), k * 80));

/**
 * The reader (▶ in the note toolbar, or ⋯ → Read it), with his streamer's flow engine (lib/notes/reader.ts): the note
 * full screen, one block at a time, its words fading in at his pace; then a breath (✦ and a mindful phrase) and the
 * next block comes by itself. A tap (Space, →) while the words still stream shows them all at once; the next tap moves
 * on, and moving on early teaches a faster pace. ‹ or ← goes back and slows it. No numbers while he reads; at the end,
 * the pace and the Flow Score for 3 seconds, then it fades back to the note.
 */
export function Reader({ title, body, onClose }: { title: string; body: string; onClose: () => void }) {
  const blocks = useMemo(() => readerBlocks(title, body), [title, body]);
  const [flow, setFlow] = useState<Flow>(() => startFlow(Number(load(PACE)) || START_WPM, Date.now()));
  const [last] = useState(() => Number(load(LAST)) || null);
  const [sound, setSound] = useState(() => load(SOUND) !== "off");
  const [taps, setTaps] = useState(() => Number(load(TAPS)) || 0);
  const [i, setI] = useState(0);
  const [revealed, setRevealed] = useState(false);              // this block's words all shown at once, by a tap
  const [phrase, setPhrase] = useState(() => presence(0, "", Math.random()));
  const [end, setEnd] = useState<Debrief | null>(null);
  const [fading, setFading] = useState(false);
  const live = useRef(flow);                                   // the flow as it is now, for timers and keys
  const loud = useRef(sound);                                  // read by the block timer, so the switch doesn't restart it
  const close = useRef(onClose);                               // the end's timer outlives the parent's re-renders
  const shownAt = useRef(0);
  const done = i >= blocks.length;

  useEffect(() => { close.current = onClose; }, [onClose]);

  const move = useCallback((how: "himself" | "itself" | "back") => {
    if (how === "back" ? i === 0 : i >= blocks.length) return;
    const r = step(live.current, how === "back" ? [] : blocks[i].words, Date.now() - shownAt.current, how);
    live.current = r.flow;
    setFlow(r.flow);
    keep(PACE, r.flow.wpm);
    setPhrase((p) => presence(r.flow.inFlow, p, Math.random()));
    setRevealed(false);
    setI(how === "back" ? i - 1 : i + 1);
  }, [i, blocks]);

  // His tap: the first, while the words still stream, shows them all; the next moves on (his ask, 2026-10-31).
  const tap = useCallback(() => {
    if (taps < HINT_TAPS) { keep(TAPS, taps + 1); setTaps(taps + 1); }
    const b = blocks[i];
    if (b && !revealed && Date.now() - shownAt.current < b.words.length * wordMs(live.current.wpm, density(b.words))) setRevealed(true);
    else move("himself");
  }, [taps, blocks, i, revealed, move]);

  // Each block streams in, breathes, and gives way to the next by itself; the end is scored once.
  useEffect(() => {
    shownAt.current = Date.now();
    if (done) {
      setEnd(debrief(live.current, last, Date.now()));
      keep(LAST, live.current.wpm);
      if (loud.current) chime();
      return;
    }
    if (loud.current) tick(560 + (i * 37) % 90, 0.006);
    const t = setTimeout(() => move("itself"), blockMs(blocks[i].words, live.current.wpm));
    return () => clearTimeout(t);
  }, [i, done, blocks, move, last]);

  // The end shows for 3 seconds, then fades back to the note by itself.
  useEffect(() => {
    if (!end) return;
    const fade = setTimeout(() => setFading(true), 3000), shut = setTimeout(() => close.current(), 3500);
    return () => { clearTimeout(fade); clearTimeout(shut); };
  }, [end]);

  useEffect(() => {
    (document.activeElement as HTMLElement | null)?.blur();            // the keyboard goes; the reader takes the screen
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === " " || e.key === "ArrowRight" || e.key === "Enter") { e.preventDefault(); tap(); }
      else if (e.key === "ArrowLeft") move("back");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tap, move, onClose]);

  const toggleSound = () => { keep(SOUND, sound ? "off" : "on"); loud.current = !sound; setSound(!sound); };

  const block = blocks[i];
  const d = block ? density(block.words) : 1;
  const icon = "absolute top-[calc(env(safe-area-inset-top)+0.75rem)] z-10 grid size-11 place-items-center rounded-full text-muted-foreground/60 hover:bg-muted hover:text-foreground";
  return (
    <div role="dialog" aria-modal="true" aria-label="Reader"
      className={cn("fixed inset-0 z-[70] flex flex-col bg-background transition-opacity duration-500", fading && "opacity-0")}>
      <div aria-hidden className="reader-progress" style={{ width: `${(Math.min(i, blocks.length) / Math.max(1, blocks.length)) * 100}%` }} />
      <button type="button" onClick={toggleSound} aria-label={sound ? "Sound off" : "Sound on"} className={cn(icon, "left-3")}>
        {sound ? <Volume2Icon className="size-5" /> : <VolumeXIcon className="size-5" />}
      </button>
      <button type="button" onClick={onClose} aria-label="Close the reader" className={cn(icon, "right-3")}>
        <XIcon className="size-5" />
      </button>

      {!done ? (
        <>
          {/* m-auto centres a block that fits and starts one that doesn't at the top, where it scrolls. */}
          <div role="button" tabIndex={-1} onClick={tap} aria-label="Next" className="flex flex-1 overflow-y-auto overscroll-contain px-7 pt-16 pb-6">
            <div key={i} className={cn("m-auto max-w-xl", revealed && "reader-shown")}>
              <p aria-live="polite" className={block.kind === "heading" ? "text-[28px] leading-tight font-semibold tracking-tight" : "text-[22px] leading-relaxed"}>
                {block.words.map((w, k) => (
                  <span key={k} className="reader-word" style={{ animationDelay: `${Math.round(k * wordMs(flow.wpm, d))}ms` }}>{w} </span>
                ))}
              </p>
              <div className="reader-breath" style={{ animationDelay: `${Math.round(block.words.length * wordMs(flow.wpm, d))}ms` }}>
                <span className="reader-aura" /><span className="reader-spark">✦</span>
                <span className="reader-phrase">{phrase}{taps < HINT_TAPS && " · tap to flow"}</span>
              </div>
            </div>
          </div>
          <div className="px-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
            <button type="button" onClick={() => move("back")} disabled={i === 0} aria-label="Back, and slower"
              className="grid size-10 place-items-center rounded-full text-muted-foreground hover:bg-muted disabled:opacity-30"><ChevronLeftIcon className="size-5" /></button>
          </div>
        </>
      ) : end && (
        <div role="button" tabIndex={-1} onClick={onClose} aria-label="Close the reader"
          className="flex flex-1 flex-col items-center justify-center gap-8 px-6 py-16 text-center">
          <div>
            <p className="text-xs font-semibold tracking-[0.16em] text-brand">✦ READING COMPLETE</p>
            {title.trim() && <p className="mt-1.5 text-lg font-semibold tracking-tight">{title}</p>}
          </div>
          <div className="flex gap-12">
            <Stat value={end.wpm} unit="wpm" up={end.growth === null || end.growth >= 0}
              sub={end.growth === null ? "★ Baseline set" : end.growth >= 0 ? `▲ +${end.growth}% vs last session` : `▼ ${end.growth}% contemplative stillness`} />
            <Stat value={end.score} unit="/ 100" sub={end.tier} />
          </div>
        </div>
      )}
    </div>
  );
}

function Stat({ value, unit, sub, up }: { value: number; unit: string; sub: string; up?: boolean }) {
  return (
    <div className="max-w-[10rem]">
      <p className="text-3xl font-semibold tabular-nums">{value}<span className="ml-1 text-xs font-normal text-muted-foreground">{unit}</span></p>
      <p className={cn("mt-1 text-xs leading-snug text-muted-foreground", up && "text-brand")}>{sub}</p>
    </div>
  );
}
