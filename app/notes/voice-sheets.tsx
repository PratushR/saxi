"use client";

import { useEffect, useRef, useState } from "react";
import { MicIcon, SquareIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { openMic, pickMime } from "@/lib/capture/mic";
import { createClient } from "@/lib/supabase/client";
import { formatClock } from "@/lib/time";

const MAX_SECONDS = 10 * 60;                  // keeps the upload far below Vercel's 4.5 MB request limit

/**
 * Records as soon as it opens. Stop (or the back button) keeps the recording; Cancel drops it.
 * ponytail: the audio is held in memory until Stop, so a killed tab loses it; Sakshi's capture saves
 * 5-second chunks (lib/capture/store.ts) if voice notes ever get long.
 */
export function RecorderSheet({ onDone }: { onDone: (blob: Blob | null) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const stop = useRef<((keep: boolean) => void) | null>(null);    // set once recording has started
  const finish = (keep: boolean) => (stop.current ? stop.current(keep) : onDone(null));
  const [seconds, setSeconds] = useState(0);
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
    let cancelled = false;
    openMic().then((mic) => {                 // survives the phone turning (lib/capture/mic.ts)
      if (cancelled) return mic.close();
      const mimeType = pickMime();
      const rec = new MediaRecorder(mic.stream, { ...(mimeType && { mimeType }), audioBitsPerSecond: 32000 });
      const chunks: Blob[] = [];
      let keep = false;
      let wakeLock: WakeLockSentinel | null = null;
      navigator.wakeLock?.request("screen").then((w) => (wakeLock = w)).catch(() => {});
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = () => {
        mic.close();
        void wakeLock?.release().catch(() => {});
        onDone(keep ? new Blob(chunks, { type: rec.mimeType || mimeType || "audio/webm" }) : null);
      };
      stop.current = (k) => {
        keep = k;
        if (rec.state !== "inactive") rec.stop();
      };
      rec.start(1000);
      const t = setInterval(() => setSeconds((s) => s + 1), 1000);
      rec.addEventListener("stop", () => clearInterval(t));
    }).catch(() => !cancelled && setBlocked(true));
    return () => {
      cancelled = true;
      stop.current?.(false);                  // never leave the mic on
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- record once, when the sheet opens
  }, []);
  useEffect(() => {
    if (seconds >= MAX_SECONDS) stop.current?.(true);
  }, [seconds]);

  return (
    <dialog
      ref={ref}
      aria-label="Recording a voice note"
      onCancel={(e) => { e.preventDefault(); finish(true); }}   // the back button keeps what was said
      className="m-auto w-[min(22rem,calc(100%-2rem))] rounded-3xl bg-background p-6 text-center text-foreground shadow-xl backdrop:bg-black/50"
    >
      {blocked ? (
        <>
          <p className="mb-4">The microphone is blocked. Allow it in the browser settings, or type the note instead.</p>
          <Button type="button" variant="outline" onClick={() => onDone(null)}>Close</Button>
        </>
      ) : (
        <>
          <div className="mx-auto grid size-24 animate-pulse place-items-center rounded-full bg-live text-live-foreground">
            <MicIcon className="size-12" />
          </div>
          <p className="mt-4 font-mono text-3xl tabular-nums">{formatClock(seconds)}</p>
          <p className="text-sm text-muted-foreground">Listening… tap stop when you&apos;re done</p>
          <div className="mt-4 flex items-center justify-between">
            <Button type="button" variant="ghost" onClick={() => finish(false)}>Cancel</Button>
            <button type="button" aria-label="Stop and save" onClick={() => finish(true)}
              className="grid size-16 place-items-center rounded-full bg-foreground text-background">
              <SquareIcon className="size-7 fill-current" />
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}

type Profile = { vocabulary: string[]; corrections: string[] };

/**
 * The voice profile: spellings every mic gets (debriefs, timer dictation, notes, F9 on the PC) and the "heard => meant"
 * pairs the notes cleanup applies. Learned from fixes to voice notes; editable here.
 */
export function ProfileDialog({ online, onClose }: { online: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [term, setTerm] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
    createClient().from("settings").select("vocabulary, corrections").maybeSingle()
      .then(({ data, error }) => {
        if (error) setError(`Couldn't load the profile. ${error.message}`);
        else setProfile({ vocabulary: data?.vocabulary ?? [], corrections: data?.corrections ?? [] });
      });
  }, []);

  const saveProfile = async (next: Profile) => {
    const prev = profile;
    setProfile(next);
    const supabase = createClient();
    const userId = (await supabase.auth.getSession()).data.session?.user.id;
    const { error } = await supabase.from("settings").update(next).eq("user_id", userId ?? "");
    if (error) {
      setProfile(prev);
      setError(`That change didn't save. ${error.message}`);
    } else setError(null);
  };
  const add = () => {
    const t = term.trim();
    setTerm("");
    if (t && profile && !profile.vocabulary.some((v) => v.toLowerCase() === t.toLowerCase())) {
      void saveProfile({ ...profile, vocabulary: [...profile.vocabulary, t] });
    }
  };

  return (
    <dialog
      ref={ref}
      aria-label="Voice profile"
      onClose={onClose}
      onClick={(e) => e.target === ref.current && ref.current.close()}
      className="m-auto max-h-[85dvh] w-[min(32rem,calc(100%-1.5rem))] overflow-y-auto rounded-xl bg-background p-4 text-foreground shadow-xl backdrop:bg-black/50"
    >
      <h2 className="text-lg font-semibold">Voice profile</h2>
      <p className="text-sm text-muted-foreground">
        Spellings every mic uses: debriefs, timer dictation, voice notes and F9 dictation on the PC. Fix a misheard name in a voice note and it&apos;s learned here.
      </p>
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
      {!profile ? (
        <p className="mt-4 text-muted-foreground">{online ? "Loading…" : "The profile needs a connection."}</p>
      ) : (
        <>
          <h3 className="mt-4 text-sm font-medium">Spellings</h3>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {profile.vocabulary.length === 0 && <span className="text-sm text-muted-foreground">Nothing yet</span>}
            {profile.vocabulary.map((v) => (
              <span key={v} className="flex items-center gap-1 rounded-full bg-muted py-0.5 pr-1 pl-2.5 text-sm">
                {v}
                <button type="button" aria-label={`Remove ${v}`}
                  onClick={() => void saveProfile({ ...profile, vocabulary: profile.vocabulary.filter((x) => x !== v) })}>
                  <XIcon className="size-3.5" />
                </button>
              </span>
            ))}
          </div>
          <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); add(); }}>
            <input aria-label="Add a name or term" placeholder="Add a name or term" value={term} onChange={(e) => setTerm(e.target.value)}
              className="h-9 min-w-0 flex-1 rounded-md border bg-transparent px-2 text-base" />
            <Button type="submit" variant="outline" disabled={!term.trim()}>Add</Button>
          </form>

          <h3 className="mt-4 text-sm font-medium">Corrections <span className="font-normal text-muted-foreground">(heard ⇒ meant, voice notes only)</span></h3>
          <ul className="mt-1 flex flex-col divide-y">
            {profile.corrections.length === 0 && <li className="text-sm text-muted-foreground">Nothing yet</li>}
            {profile.corrections.map((c) => (
              <li key={c} className="flex items-center justify-between gap-2 py-1 text-sm">
                {c.replace(" => ", " ⇒ ")}
                <button type="button" aria-label={`Remove ${c}`} className="p-1"
                  onClick={() => void saveProfile({ ...profile, corrections: profile.corrections.filter((x) => x !== c) })}>
                  <XIcon className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="mt-4 flex justify-end">
        <Button type="button" variant="outline" onClick={() => ref.current?.close()}>Close</Button>
      </div>
    </dialog>
  );
}
