"use client";

import { useState } from "react";
import { ClockIcon } from "lucide-react";
import { Sheet } from "@/components/sheet";
import { resolveEndTime, resolveStartTime, timeOfDay } from "@/lib/time";
import { gaps, type Session } from "@/lib/timer/session";
import { cn } from "@/lib/utils";
import { BigMic } from "./session-sheet";

const chip = "inline-flex h-10 items-center gap-1.5 rounded-full border px-3.5 text-sm";

/**
 * Work he didn't time. It offers the gaps between today's sessions (newest first), or two times he picks, then
 * what it was, said or typed. Adding is the one explicit step here: it makes a new session, summarised like any.
 */
export function AddTimeSheet({ sessions, onAdd, onClose }: {
  sessions: Session[];
  onAdd: (from: string, to: string, words: string, voice: boolean) => Promise<string | null>;
  onClose: () => void;
}) {
  const [options] = useState(() => gaps(sessions));
  const [span, setSpan] = useState(options[0] ?? null);
  const [custom, setCustom] = useState(options.length === 0);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [words, setWords] = useState("");
  const [voice, setVoice] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const add = async () => {
    let range = custom ? null : span;
    if (custom) {
      const now = new Date();
      const start = resolveStartTime(from, now);                 // the most recent such time before now
      const end = start && resolveEndTime(to, start, now);
      if (!start || !end) return setError("Pick two times that have already passed, the second after the first.");
      range = { from: start.toISOString(), to: end.toISOString() };
    }
    if (!range) return;
    setSaving(true);
    const why = await onAdd(range.from, range.to, words, voice);
    setSaving(false);
    if (why) setError(why);
    else onClose();
  };

  return (
    <Sheet label="Add time you didn't track" onClose={onClose}>
      <div className="flex flex-col gap-4 px-3 pb-2">
        <h2 className="text-lg font-semibold tracking-tight">Add time you didn&apos;t track</h2>
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">When?</span>
          <div className="flex flex-wrap gap-2">
            {options.map((g) => (
              <button key={g.from} type="button" aria-pressed={!custom && span === g} onClick={() => { setCustom(false); setSpan(g); setError(null); }}
                className={cn(chip, !custom && span === g && "border-primary bg-accent font-medium")}>
                {timeOfDay(g.from)} – {timeOfDay(g.to)}
              </button>
            ))}
            <button type="button" aria-pressed={custom} onClick={() => { setCustom(true); setError(null); }} className={cn(chip, custom && "border-primary bg-accent font-medium")}>
              <ClockIcon className="size-4 text-muted-foreground" />Pick times
            </button>
          </div>
          {custom && (
            <div className="flex items-center gap-2 text-sm">
              <label className="flex items-center gap-2">From <input type="time" value={from} onChange={(e) => setFrom(e.target.value)} className="h-10 rounded-lg border bg-background px-2 text-base" /></label>
              <label className="flex items-center gap-2">to <input type="time" value={to} onChange={(e) => setTo(e.target.value)} className="h-10 rounded-lg border bg-background px-2 text-base" /></label>
            </div>
          )}
        </div>
        <BigMic onText={(said) => { setWords((w) => (w.trim() ? `${w.trim()}\n\n${said}` : said)); setVoice(true); }} />
        <textarea aria-label="What it was" rows={3} value={words} onChange={(e) => setWords(e.target.value)} placeholder="What was it? Or type it…"
          className="w-full resize-none rounded-2xl bg-muted px-4 py-3 text-base outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/50" />
        {error && <p role="alert" className="text-sm text-muted-foreground">{error}</p>}
        <button type="button" onClick={add} disabled={saving || (custom ? !(from && to) : !span)}
          className="h-12 rounded-2xl bg-primary text-base font-medium text-primary-foreground disabled:opacity-50">
          {saving ? "Adding…" : "Add"}
        </button>
      </div>
    </Sheet>
  );
}
