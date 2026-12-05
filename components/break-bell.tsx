"use client";

import { useEffect, useRef, useState } from "react";
import { Sheet, SheetTitle } from "@/components/sheet";
import { SessionSheet } from "@/app/time/session-sheet";
import { useSessions } from "@/app/time/use-sessions";
import { bellAt, boxPhase, type Snooze } from "@/lib/timer/breaks";
import type { Session } from "@/lib/timer/session";
import { formatClock } from "@/lib/time";
import { buzz } from "@/lib/native";

export type Running = { id: string; started_at: string; item_id: string | null } | null;
export type Breaks = { after: number; length: number } | null;

// A snooze belongs to one session and this device (a per-device convenience, so localStorage).
const key = (id: string) => `saxi:break:${id}`;
const readSnooze = (id: string): Snooze => {
  try { return JSON.parse(localStorage.getItem(key(id)) ?? "null"); } catch { return null; }
};
const writeSnooze = (id: string, s: Snooze) => { try { localStorage.setItem(key(id), JSON.stringify(s)); } catch { /* private window */ } };

/** A soft bell: three sine partials fading over a few seconds (Web Audio, nothing to download), and a buzz on a phone. */
function chime() {
  try {
    buzz(180);
    const ctx = new AudioContext();
    const now = ctx.currentTime;
    for (const [freq, gain] of [[528, 0.16], [792, 0.05], [1056, 0.03]]) {
      const osc = ctx.createOscillator();
      const vol = ctx.createGain();
      osc.frequency.value = freq;
      vol.gain.setValueAtTime(0, now);
      vol.gain.linearRampToValueAtTime(gain, now + 0.02);
      vol.gain.exponentialRampToValueAtTime(0.0001, now + 3.5);
      osc.connect(vol).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 3.6);
    }
    setTimeout(() => void ctx.close(), 4000);
  } catch { /* no audio here: the sheet still shows */ }
}

/**
 * Mindful breaks (Upgrades B7, his note of 29 Oct): after a stretch of one session (50 minutes unless Settings says
 * otherwise), a soft bell and a sheet: take a break (the session stops; box breathing for the break; "Back to it"
 * starts a new session on the same task), snooze 5 or 15, or not this session. Lives with the bottom bar, so it
 * rings on any screen.
 */
export function BreakBell({ running, breaks }: { running: Running; breaks: Breaks }) {
  const [version, setVersion] = useState(0);
  const [ringing, setRinging] = useState<string | null>(null);               // the session the sheet is for
  const [rest, setRest] = useState<{ itemId: string | null; from: number; until: number } | null>(null);
  const [stopped, setStopped] = useState<Session | null>(null);              // the session the break ended, while its sheet is open

  useEffect(() => {
    if (!running || !breaks || ringing) return;
    const at = bellAt(running.started_at, breaks.after, readSnooze(running.id));
    if (at === null) return;
    const t = setTimeout(() => { chime(); setRinging(running.id); }, Math.max(0, at - Date.now()));
    return () => clearTimeout(t);
  }, [running, breaks, ringing, version]);

  const later = (s: Snooze) => {
    if (ringing) writeSnooze(ringing, s);
    setRinging(null);
    setVersion((v) => v + 1);
  };
  const breathe = (itemId: string | null) => {
    setStopped(null);
    const from = Date.now();
    setRest({ itemId, from, until: from + (breaks?.length ?? 10) * 60_000 });
  };
  // The session ends like a tap on Stop: the same sheet asks what happened (his bug of 4 Nov: an empty row after the
  // break), then the break begins.
  const take = async () => {
    const itemId = running?.item_id ?? null;
    setRinging(null);
    const res = await fetch("/api/time/stop", { method: "POST" }).catch(() => null);
    window.dispatchEvent(new Event("sakshi:timer"));
    const session = res?.ok ? ((await res.json().catch(() => ({}))).session as Session | undefined) : undefined;
    if (session) setStopped(session);
    else breathe(itemId);
  };

  return (
    <>
      {ringing && breaks && (
        <Sheet label="A break" onClose={() => later({ until: Date.now() + 5 * 60_000 })}>
          <SheetTitle hint="A few minutes away from the screen, then back to it.">{breaks.after} minutes in. A break?</SheetTitle>
          <div className="flex flex-col gap-2 px-1 pb-2">
            <button type="button" onClick={() => void take()} className="h-12 rounded-2xl bg-primary font-medium text-primary-foreground">
              Take a break · {breaks.length} min
            </button>
            <div className="flex gap-2">
              <button type="button" onClick={() => later({ until: Date.now() + 5 * 60_000 })} className="h-12 flex-1 rounded-2xl bg-muted font-medium">Snooze 5</button>
              <button type="button" onClick={() => later({ until: Date.now() + 15 * 60_000 })} className="h-12 flex-1 rounded-2xl bg-muted font-medium">Snooze 15</button>
            </div>
            <button type="button" onClick={() => later("off")} className="h-11 text-sm text-muted-foreground">Not this session</button>
          </div>
        </Sheet>
      )}
      {stopped && <StopSheet stopped={stopped} onDone={() => breathe(stopped.item_id)} />}
      {rest && <BoxBreath rest={rest} onClose={() => setRest(null)} />}
    </>
  );
}

/** The Timer's Stop sheet, on whatever screen the bell rang. Sessions are read from this one's start, so it's in the list. */
function StopSheet({ stopped, onDone }: { stopped: Session; onDone: () => void }) {
  const t = useSessions(stopped.started_at);
  const session = t.sessions.find((s) => s.id === stopped.id);
  const gone = !t.loading && !session;                    // couldn't load it: straight to the break, as before
  const ended = useRef(false);
  useEffect(() => { if (gone && !ended.current) { ended.current = true; onDone(); } }, [gone, onDone]);
  if (!session) return null;
  return (
    <SessionSheet
      session={session}
      mode="stop"
      task={stopped.item?.title ?? null}
      projects={t.projects}
      busy={t.busy.has(session.id)}
      onChange={(c) => void t.update(session, c)}
      onClose={onDone}
      onTickTask={(done) => session.item_id && void t.tickTask(session.item_id, done)}
      onDelete={() => { void t.remove(session); onDone(); }}
      onSummariseAgain={() => void t.summariseAgain(session)}
      onAddProject={(name) => void t.addProject(session, name)}
    />
  );
}

/** The break itself: box breathing, a circle that grows, holds, shrinks and rests, 4 seconds each, until the break is up. */
function BoxBreath({ rest, onClose }: { rest: { itemId: string | null; from: number; until: number }; onClose: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  const over = now >= rest.until;
  useEffect(() => {
    if (over) { chime(); return; }
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [over]);
  const back = async () => {
    await fetch("/api/time/start", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(rest.itemId ? { item_id: rest.itemId } : {}) }).catch(() => {});
    window.dispatchEvent(new Event("sakshi:timer"));
    onClose();
  };
  return (
    <div role="dialog" aria-modal="true" aria-label="Break" className="fixed inset-0 z-[70] flex flex-col items-center justify-center gap-10 bg-background px-6">
      <div className="relative grid size-64 place-items-center">
        <span aria-hidden className="box-breath absolute inset-0 rounded-full bg-primary/15 ring-1 ring-primary/40" />
        <span className="relative text-xl font-light">{over ? "Break's over" : boxPhase(now - rest.from)}</span>
      </div>
      <p className="font-mono text-sm text-muted-foreground tabular-nums">{over ? "" : formatClock(Math.ceil((rest.until - now) / 1000))}</p>
      <div className="flex gap-2">
        <button type="button" onClick={() => void back()} className="h-12 rounded-2xl bg-primary px-5 font-medium text-primary-foreground">Back to it</button>
        <button type="button" onClick={onClose} className="h-12 rounded-2xl bg-muted px-5 font-medium">Done</button>
      </div>
    </div>
  );
}
