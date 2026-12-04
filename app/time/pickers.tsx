"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatDuration, resolveEndTime, resolveStartTime, timeOfDay, toTimeInput } from "@/lib/time";
import { focusStep } from "@/lib/timer/session";

const chip = "rounded-full border px-3 py-1 text-sm disabled:opacity-40";

/**
 * Focus in 5 steps, scattered to deep, saved on the 1-10 scale the reports use (step n = 2n). One tap; tapping the
 * current step clears it, since it stays optional.
 */
export function FocusPicker({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) {
  const step = focusStep(value);
  return (
    <div>
      <div role="radiogroup" aria-label="Focus, from scattered to deep" className="grid grid-cols-5 gap-2">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={step === n}
            aria-label={`Focus ${n} of 5`}
            onClick={() => onChange(step === n ? null : n * 2)}
            className={cn(
              "h-10 rounded-xl text-sm tabular-nums",
              step !== null && n <= step ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
              step === n && "font-semibold",
            )}
          >
            {n}
          </button>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-xs text-muted-foreground">
        <span>scattered</span>
        <span>deep</span>
      </div>
    </div>
  );
}

const PRESETS = [["¼", 0.25], ["½", 0.5], ["¾", 0.75], ["All", 1]] as const;

/**
 * "This took an hour but could have taken ten minutes." Whole minutes, clamped to the tracked time:
 * longer than it took means nothing and would push efficiency past 100%.
 */
export function EffectivePicker({ actual, value, onChange }: {
  actual: number; value: number | null; onChange: (seconds: number | null) => void;
}) {
  const shown = (v: number | null) => (v === null ? "" : String(Math.round(v / 60)));
  const [text, setText] = useState(shown(value));
  const [seen, setSeen] = useState(value);
  if (value !== seen) {                                        // a preset, Clear, or a moved start changed it
    setSeen(value);
    setText(shown(value));
  }

  const commit = (raw: string) => {
    setText(raw);
    if (!raw.trim()) return onChange(null);
    const minutes = Number(raw);
    if (Number.isFinite(minutes) && minutes >= 0) onChange(Math.min(Math.round(minutes * 60), actual));
  };
  const percent = value !== null && actual > 0 ? Math.round((value / actual) * 100) : null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <input
          id="effective"
          type="number"
          inputMode="numeric"
          min={0}
          max={Math.max(1, Math.round(actual / 60))}
          placeholder="—"
          value={text}
          onChange={(e) => commit(e.target.value)}
          className="h-9 w-20 rounded-md border bg-transparent px-2 text-base tabular-nums"
        />
        <span className="text-sm text-muted-foreground">min of {formatDuration(actual)} tracked</span>
      </div>
      <div className="flex flex-wrap gap-2">
        {PRESETS.map(([label, f]) => (
          <button key={label} type="button" className={chip} onClick={() => onChange(Math.round(actual * f))}>{label}</button>
        ))}
        {value !== null && <button type="button" className={chip} onClick={() => onChange(null)}>Clear</button>}
      </div>
      <p aria-live="polite" className="text-sm text-muted-foreground">
        {percent === null
          ? "Optional: how long the work could realistically have taken."
          : <><span className="font-medium text-foreground">{percent}% effective</span>
            {value! < actual && ` · ${formatDuration(actual - value!)} overhead`}</>}
      </p>
    </div>
  );
}

const NUDGES = [-15, -5, 5, 15];

/**
 * Fix one end of a session. The start ("I forgot to hit start"): the most recent such time before the end. The end
 * ("I stopped earlier"): the first such time after the start, never past `latest`. A session stays at least a
 * minute long. The native time input opens the phone's own clock; the nudges cover the usual "about ten minutes".
 */
export function TimePicker({ edge, value, original, other, latest, onChange, onClose }: {
  edge: "start" | "end";
  value: string;                    // this end now
  original: string;                 // this end before any change, for Reset
  other: string;                    // the other end, which stays put
  latest: Date;                     // the end can't move past this
  onChange: (iso: string) => void;
  onClose: () => void;
}) {
  const ms = Date.parse(value);
  const otherMs = Date.parse(other);
  const [lo, hi] = edge === "start" ? [-Infinity, otherMs - 60_000] : [otherMs + 60_000, latest.getTime()];
  const [text, setText] = useState(toTimeInput(value));
  const [seen, setSeen] = useState(value);
  const [refused, setRefused] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  if (value !== seen) {                                        // a nudge or Reset moved it
    setSeen(value);
    setText(toTimeInput(value));
  }
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
    try { input.current?.showPicker?.(); } catch { /* some browsers need a fresh tap */ }
  }, []);

  const commit = (raw: string) => {
    setText(raw);
    if (!raw) return;                                          // half-typed on a keyboard
    const at = edge === "start" ? resolveStartTime(raw, new Date(otherMs)) : resolveEndTime(raw, new Date(otherMs), latest);
    const ok = at !== null && at.getTime() >= lo && at.getTime() <= hi;
    setRefused(!ok);
    if (ok) onChange(at.toISOString());
  };
  const shift = Math.round(Math.abs(ms - Date.parse(original)) / 1000);

  return (
    <div role="group" aria-label={edge === "start" ? "Start time" : "End time"} className="flex flex-col gap-2 rounded-2xl bg-muted p-3">
      <p className="text-sm font-medium">{edge === "start" ? "When did you start?" : "When did you stop?"}</p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={input}
          type="time"
          step={60}
          aria-label={edge === "start" ? "Start time" : "End time"}
          value={text}
          onChange={(e) => commit(e.target.value)}
          className="h-10 rounded-lg border bg-background px-2 text-base tabular-nums"
        />
        {NUDGES.map((m) => (
          <button key={m} type="button" className={cn(chip, "bg-background")} disabled={ms + m * 60_000 < lo || ms + m * 60_000 > hi}
            onClick={() => { setRefused(false); onChange(new Date(ms + m * 60_000).toISOString()); }}>
            {m > 0 ? `+${m}` : `−${-m}`}
          </button>
        ))}
      </div>
      <p aria-live="polite" className="text-sm">
        {refused ? (edge === "start" ? "That time is after the session ended." : "That's outside this session.")
          : <><span className="font-medium">{formatDuration(Math.abs(otherMs - ms) / 1000)}</span> session
            {shift > 0 && <span className="text-muted-foreground"> · {formatDuration(shift)} {ms < Date.parse(original) ? "earlier" : "later"}</span>}</>}
      </p>
      <div className="flex items-center justify-between">
        {ms !== Date.parse(original)
          ? <button type="button" className="text-sm underline" onClick={() => { setRefused(false); onChange(original); }}>Reset to {timeOfDay(original)}</button>
          : <span />}
        <Button type="button" size="sm" variant="outline" onClick={onClose}>Done</Button>
      </div>
    </div>
  );
}
