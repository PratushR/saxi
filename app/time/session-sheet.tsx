"use client";

import { useRef, useState } from "react";
import { CheckIcon, LoaderCircleIcon, MicIcon, RefreshCwIcon, SquareIcon, Trash2Icon } from "lucide-react";
import { useDictation } from "@/components/dictate-button";
import { MindfulLine } from "@/components/mindful";
import { ProjectSelect } from "@/components/project-select";
import { MenuRow, Sheet } from "@/components/sheet";
import { formatClock, formatDuration, timeOfDay } from "@/lib/time";
import { sessionSeconds, type ProjectRef, type Session } from "@/lib/timer/session";
import { cn } from "@/lib/utils";
import { EffectivePicker, FocusPicker, TimePicker } from "./pickers";
import { SeenOnPc } from "./tracking";
import type { Changes } from "./use-sessions";

const LONG = 3 * 3600;          // a stop after this long asks first whether the timer ran on by itself
const label = "text-sm font-medium";

/** The mic as the biggest thing on the sheet: tap, talk, tap; the words land in the box below. */
export function BigMic({ onText, small = false }: { onText: (words: string) => void; small?: boolean }) {
  const d = useDictation({ onText });
  const status = d.phase === "recording" ? <>Listening · <span className="tabular-nums">{formatClock(d.seconds)}</span> · tap to finish</>
    : d.phase === "sending" ? <MindfulLine /> : d.message ?? (small ? "Add more by talking" : "Tap and talk");
  return (
    <div className={cn("flex items-center gap-3", small ? "flex-row" : "flex-col")}>
      <button type="button" onClick={d.toggle} disabled={d.phase === "sending"}
        aria-label={d.phase === "recording" ? "Stop and write it down" : d.phase === "sending" ? "Writing it down" : "Talk"}
        className={cn("grid shrink-0 place-items-center rounded-full bg-primary text-primary-foreground shadow-lg shadow-primary/30 disabled:opacity-70",
          small ? "size-11" : "size-20", d.phase === "recording" && "animate-pulse bg-live text-live-foreground")}>
        {d.phase === "recording" ? <SquareIcon className={cn("fill-current", small ? "size-4" : "size-7")} />
          : d.phase === "sending" ? <LoaderCircleIcon className={cn("animate-spin", small ? "size-5" : "size-8")} />
          : <MicIcon className={small ? "size-5" : "size-8"} />}
      </button>
      <p role="status" className="text-sm text-muted-foreground">
        {status}
        {d.kept && d.phase === "idle" && <> · <button type="button" className="font-medium text-foreground underline" onClick={d.retry}>Retry</button></>}
      </p>
    </div>
  );
}

/**
 * One session in one sheet. After Stop ("stop"): say or type what got done, tick off the task it was started on,
 * focus; all optional. Later ("edit"): also the project, Gemini's summary and "could have taken". Everything saves
 * as it changes (the words when they land, when the box loses focus, and on close), so there's no Save button.
 * Only new words are summarised again.
 */
export function SessionSheet({ session, mode, task, projects, busy, onChange, onClose, onTickTask, onDelete, onSummariseAgain, onAddProject }: {
  session: Session;
  mode: "stop" | "edit";
  task: string | null;                                   // the task it was started on, after Stop
  projects: ProjectRef[];
  busy: boolean;
  onChange: (changes: Changes) => void;
  onClose: () => void;
  onTickTask: (done: boolean) => void;
  onDelete: () => void;
  onSummariseAgain: () => void;
  onAddProject: (name: string) => void;
}) {
  const [words, setWords] = useState(session.description ?? "");
  const saved = useRef(session.description ?? "");
  const [voice, setVoice] = useState(session.input_mode === "voice");
  const [ticked, setTicked] = useState(false);
  const [picking, setPicking] = useState<{ edge: "start" | "end"; original: string; latest: string } | null>(null);
  const [checked, setChecked] = useState(false);          // answered "Still right?"

  const end = session.ended_at ?? session.started_at;
  const seconds = sessionSeconds(session);

  const saveWords = (next: string, mode: "text" | "voice" = voice ? "voice" : "text") => {
    if (next.trim() === saved.current.trim()) return;
    saved.current = next;
    onChange({ description: next, input_mode: mode });
  };
  const addWords = (said: string) => {
    const next = words.trim() ? `${words.trim()}\n\n${said}` : said;
    setWords(next);
    setVoice(true);
    saveWords(next, "voice");
  };
  const pick = (edge: "start" | "end") =>
    setPicking((p) => (p?.edge === edge ? null : { edge, original: edge === "start" ? session.started_at : end, latest: new Date().toISOString() }));

  const times = (
    <p className="flex flex-wrap items-center gap-x-1 text-sm text-muted-foreground">
      <span>{formatDuration(seconds)} ·</span>
      <button type="button" aria-expanded={picking?.edge === "start"} aria-label={`Change the start, now ${timeOfDay(session.started_at)}`}
        onClick={() => pick("start")} className="rounded px-0.5 underline decoration-dotted underline-offset-4">{timeOfDay(session.started_at)}</button>
      <span>–</span>
      <button type="button" aria-expanded={picking?.edge === "end"} aria-label={`Change the end, now ${timeOfDay(end)}`}
        onClick={() => pick("end")} className="rounded px-0.5 underline decoration-dotted underline-offset-4">{timeOfDay(end)}</button>
    </p>
  );
  const picker = picking && (
    <TimePicker
      edge={picking.edge}
      value={picking.edge === "start" ? session.started_at : end}
      original={picking.original}
      other={picking.edge === "start" ? end : session.started_at}
      latest={new Date(picking.latest)}
      onChange={(iso) => onChange(picking.edge === "start" ? { started_at: iso } : { ended_at: iso })}
      onClose={() => setPicking(null)}
    />
  );
  const box = (
    <textarea
      aria-label="What you did"
      rows={mode === "stop" ? 3 : 4}
      value={words}
      onChange={(e) => setWords(e.target.value)}
      onBlur={() => saveWords(words)}
      placeholder={mode === "stop" ? "or type it…" : "Nothing written yet"}
      className="w-full resize-none rounded-2xl bg-muted px-4 py-3 text-base outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
    />
  );
  const status = busy ? "Saving…" : session.description ? "Saved" : "";

  return (
    <Sheet label={mode === "stop" ? "What got done?" : "Session"} onClose={() => { saveWords(words); onClose(); }}>
      <div className="flex flex-col gap-4 px-3 pb-2">
        <div>
          <div className="flex items-baseline gap-3">
            <h2 className={cn("flex-1 font-semibold tracking-tight", mode === "stop" ? "text-lg" : "text-xl leading-snug")}>
              {mode === "stop" ? "What got done?"
                : session.ai_status === "pending" && busy ? "Summarising…" : session.title ?? <span className="text-muted-foreground">No title yet</span>}
            </h2>
            {status && <span className="shrink-0 text-xs font-medium text-brand">{status}</span>}
          </div>
          {times}
        </div>

        {mode === "stop" && seconds > LONG && !checked && (
          <div className="rounded-2xl bg-accent p-3 text-[15px]">
            <p><b className="font-semibold">Running since {timeOfDay(session.started_at)}: {formatDuration(seconds)}.</b> Still right?</p>
            <div className="mt-3 flex gap-2">
              <button type="button" onClick={() => setChecked(true)} className="h-11 flex-1 rounded-xl bg-background text-sm font-medium">Yes, all of it</button>
              <button type="button" onClick={() => { setChecked(true); pick("end"); }} className="h-11 flex-1 rounded-xl bg-primary text-sm font-medium text-primary-foreground">I stopped earlier</button>
            </div>
          </div>
        )}
        {picker}

        {mode === "stop" ? (
          <>
            <BigMic onText={addWords} />
            {box}
            {session.ended_at && <SeenOnPc from={session.started_at} to={session.ended_at} open={false} />}
            {task && session.item_id && (
              <div className="flex flex-col gap-2">
                <p className={label}>Done with “{task}”?</p>
                <button type="button" aria-pressed={ticked} onClick={() => { setTicked(!ticked); onTickTask(!ticked); }}
                  className={cn("flex h-11 items-center justify-center gap-2 rounded-xl text-sm font-medium", ticked ? "bg-primary text-primary-foreground" : "bg-muted")}>
                  <CheckIcon className="size-4" />{ticked ? "Ticked off" : "Tick it off"}
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            <label className="flex flex-col gap-2">
              <span className={label}>Project</span>
              <ProjectSelect value={session.project_id} projects={projects} onChange={(id) => onChange({ project_id: id })}
                className="h-11 rounded-xl border bg-background px-3 text-base" />
              {!session.project_id && session.project_suggestion && (
                <button type="button" onClick={() => onAddProject(session.project_suggestion!)} className="self-start text-sm text-brand underline underline-offset-4">
                  Add “{session.project_suggestion}” as a project
                </button>
              )}
            </label>
            {session.summary && <p className="text-[15px] leading-relaxed">{session.summary}</p>}
            {session.ai_status === "failed" && !session.auto && <p className="text-sm text-muted-foreground">The summary didn&apos;t go through.</p>}
            {session.ended_at && <SeenOnPc from={session.started_at} to={session.ended_at} open={session.auto} />}
            <div className="flex flex-col gap-2">
              <span className={label}>Your words</span>
              {box}
              <BigMic onText={addWords} small />
            </div>
          </>
        )}

        <div className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between">
            <span className={label}>How focused?</span>
            <span className="text-xs text-muted-foreground">optional</span>
          </div>
          <FocusPicker value={session.focus_level} onChange={(focus_level) => onChange({ focus_level })} />
        </div>

        {mode === "edit" && (
          <>
            <div className="flex flex-col gap-2">
              <span className={label}>Could have taken</span>
              <EffectivePicker actual={seconds} value={session.effective_seconds} onChange={(effective_seconds) => onChange({ effective_seconds })} />
            </div>
            <div className="-mx-3 border-t pt-2">
              {session.description && <MenuRow icon={RefreshCwIcon} label={busy ? "Working…" : "Summarise again"} disabled={busy} onClick={onSummariseAgain} />}
              <MenuRow icon={Trash2Icon} label="Delete session" onClick={() => confirm("Delete this session? It can't be undone.") && onDelete()} />
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}
