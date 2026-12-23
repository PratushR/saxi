"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useCallback, useEffect, useRef, useState } from "react";
import { LoaderCircleIcon, SquareIcon, Volume2Icon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { AiMark } from "@/components/ai-mark";
import { AskAnswer } from "@/components/ask-answer";
import { Mark } from "@/components/mark/mark";
import { MindfulWait } from "@/components/mindful";
import type { Op } from "@/lib/extraction/schema";
import { dayLabel, inDays, localDay } from "@/lib/time";
import { playNow, takeTurn } from "@/lib/voice-turns";
import { Markdown } from "@/app/notes/markdown-view";

type EntryView = {
  id: string; status: string; error: string | null; transcript: string | null; summary: string | null;
  entry_day: string | null; questions: string[]; ops: Op[]; applied_ops: Op[] | null;
  items: Record<string, { title: string; due: string | null }>; notes: Record<string, string>; projects: Record<string, string>;
  audio_url: string | null;
  reply: { answer: string; only_questions: boolean } | { error: string } | null;
  trial_ends: string | null;
};

const GROUPS: { label: string; ops: Op["op"][] }[] = [
  { label: "Done", ops: ["complete_item", "log_done"] },
  { label: "New", ops: ["create_item", "create_project"] },
  { label: "Moved", ops: ["reschedule_item"] },
  { label: "Progress", ops: ["log_progress"] },
  { label: "Blocked", ops: ["flag_blocker"] },
  { label: "Dropped", ops: ["drop_item"] },
  { label: "Picks", ops: ["plan_today"] },
  { label: "Decisions", ops: ["log_decision"] },
  { label: "Notes", ops: ["create_note", "append_to_note"] },
  { label: "Ideas", ops: ["capture_idea"] },
  { label: "Wins", ops: ["log_win"] },
];

/** Where a card goes. One that only gives an old task its new words moves nothing. */
const groupOf = (o: Op) => (o.op === "reschedule_item" && o.rename && !o.due_date ? "New" : GROUPS.find((g) => g.ops.includes(o.op))?.label);

// While it works, the screen shows a breath and reflections (components/mindful.tsx), not the step's name.
const STEPS = ["uploaded", "transcribing", "extracting"];
const isWorking = (status: string | undefined) => STEPS.includes(status ?? "");

export default function EntryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [entry, setEntry] = useState<EntryView | null>(null);
  const [ticked, setTicked] = useState<boolean[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [fresh, setFresh] = useState<boolean | null>(null);   // opened while still working: he just spoke, so speak back
  const [settling, setSettling] = useState(false);             // the work just finished: the mark settles first
  const lastStatus = useRef<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/entries/${id}`, { cache: "no-store" });
    if (!res.ok) return setMessage(res.status === 404 ? "This entry isn't here." : "Couldn't load this entry. Pull to refresh.");
    const e = (await res.json()) as EntryView;
    if (isWorking(lastStatus.current ?? undefined) && !isWorking(e.status) && e.status !== "failed") setSettling(true);
    lastStatus.current = e.status;
    setFresh((f) => f ?? isWorking(e.status));
    setEntry((prev) => {
      if (prev?.status !== e.status) setTicked(e.ops.map((o) => o.confidence === "high")); // low confidence starts unticked
      return e;
    });
  }, [id]);

  // First load, then poll every second while the server is working: a spoken question waits on this.
  useEffect(() => {
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);
  useEffect(() => {
    if (!entry || !isWorking(entry.status)) return;
    const t = setInterval(load, 1000);
    return () => clearInterval(t);
  }, [entry, load]);

  const rerun = async (transcript?: string) => {
    setBusy(true);
    setMessage(null);
    const res = await fetch(`/api/entries/${id}/process`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(transcript ? { transcript } : {}),
    });
    setBusy(false);
    if (!res.ok && res.status !== 409) return setMessage("That didn't go through. Try again in a moment.");
    setEditing(false);
    load();
  };

  const apply = async () => {
    if (!entry) return;
    setBusy(true);
    setMessage(null);
    const res = await fetch(`/api/entries/${id}/apply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ops: entry.ops.filter((_, i) => ticked[i]) }),
    });
    setBusy(false);
    if (!res.ok && res.status !== 409) return setMessage(`Couldn't apply: ${(await res.json().catch(() => ({}))).error ?? res.status}`);
    router.refresh();                                            // the preloaded Witness and Timeline are out of date now
    load();
  };

  const archive = async () => {
    setBusy(true);
    setMessage(null);
    const res = await fetch(`/api/entries/${id}/archive`, { method: "POST" });
    setBusy(false);
    if (!res.ok) return setMessage("Couldn't archive this one right now. Try again in a moment.");
    router.refresh();
    router.push("/capture");
  };

  if (!entry) return <Shell>{message ?? <p className="text-muted-foreground">Loading…</p>}</Shell>;

  if (isWorking(entry.status) || settling) {
    const step = settling ? STEPS.length : STEPS.indexOf(entry.status) + 1;
    return (
      <Shell>
        <div className="flex flex-1 flex-col items-center justify-center gap-5 py-16 text-center">
          <Mark size={144} busy={!settling} onSettled={() => setSettling(false)} label="Saxi is reading your recording" />
          {settling ? <p className="min-h-28 text-xl font-light">Ready</p> : <MindfulWait seed={entry.id} />}
          <div aria-hidden className="flex gap-1.5">
            {STEPS.map((k, i) => <span key={k} className={`size-1.5 rounded-full ${i < step ? "bg-primary" : "bg-muted"}`} />)}
          </div>
          <p className="text-sm text-muted-foreground">You can leave this screen; it keeps going.</p>
        </div>
      </Shell>
    );
  }

  const today = localDay();
  const day = (d: string) => (d ? dayLabel(d, today) : "");
  const projectName = (o: Op) => entry.projects[o.project_id] || o.new_project_name || "";

  const transcriptBlock = (
    <details className="rounded-lg border px-3 py-2">
      <summary className="cursor-pointer text-sm text-muted-foreground">Transcript{entry.audio_url ? " and audio" : ""}</summary>
      {entry.audio_url && <audio controls src={entry.audio_url} className="mt-2 w-full" />}
      <p className="mt-2 whitespace-pre-wrap text-sm">{entry.transcript || "(no transcript yet)"}</p>
      {entry.status !== "applied" && entry.transcript && (
        <Button variant="link" className="px-0" onClick={() => { setDraft(entry.transcript ?? ""); setEditing(true); }}>
          Edit transcript and re-run
        </Button>
      )}
    </details>
  );

  if (editing) {
    return (
      <Shell>
        <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={14} className="text-base" />
        <div className="flex gap-2">
          <Button className="h-12 flex-1" disabled={busy || !draft.trim()} onClick={() => rerun(draft)}>Re-run</Button>
          <Button variant="outline" className="h-12" onClick={() => setEditing(false)}>Cancel</Button>
        </div>
      </Shell>
    );
  }

  if (entry.status === "failed") {
    return (
      <Shell>
        <h1 className="text-xl font-semibold">Didn&apos;t go through</h1>
        <p className="text-muted-foreground">Your recording is safe. Retry, or edit the transcript if there is one.</p>
        {entry.error && <p className="rounded-lg bg-muted p-3 text-xs text-muted-foreground">{entry.error}</p>}
        <Button className="h-12" disabled={busy} onClick={() => rerun()}>Retry</Button>
        <Button variant="outline" className="h-12" disabled={busy} onClick={archive}>Archive</Button>
        {message && <p className="text-sm text-destructive">{message}</p>}
        {transcriptBlock}
      </Shell>
    );
  }

  const ops = entry.status === "applied" ? entry.applied_ops ?? [] : entry.ops;
  const count = ticked.filter(Boolean).length;
  const reply = entry.reply;

  return (
    <Shell>
      <div>
        <p className="text-sm text-muted-foreground">{entry.entry_day ? day(entry.entry_day) : ""}</p>
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <Mark kind="line" size={22} className="text-brand" />
          {entry.status === "applied" ? "Saved" : entry.status === "archived" ? "Archived"
            : entry.status === "answered" ? "Answered" : "Is this right?"}
        </h1>
        {entry.summary && entry.status !== "answered" && <p className="mt-1 text-muted-foreground">{entry.summary}</p>}
      </div>

      {reply && "answer" in reply && reply.answer && <ReplyCard id={entry.id} text={reply.answer} autoPlay={Boolean(fresh)} />}
      {reply && "error" in reply && entry.status === "needs_review" && (
        <p className="text-sm text-muted-foreground">
          Saxi couldn&apos;t check this for questions.{" "}
          <button type="button" className="underline" disabled={busy} onClick={() => rerun()}>Try again</button>
        </p>
      )}

      {entry.status === "needs_review" && entry.questions.length > 0 && (
        <AskAnswer questions={entry.questions} speakUrl={`/api/entries/${entry.id}/reply?what=questions`} autoPlay={Boolean(fresh)}
          onSend={async (text) => {
            const res = await fetch(`/api/entries/${id}/answer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
            if (!res.ok) return (await res.json().catch(() => ({}))).error ?? "That didn't go through. Try again in a moment.";
            setFresh(true);
            await load();
            return null;
          }} />
      )}

      {entry.trial_ends && <TrialLine endsAt={entry.trial_ends} autoPlay={Boolean(fresh)} />}

      {GROUPS.map((g) => {
        const rows = ops.map((o, i) => ({ o, i })).filter(({ o }) => groupOf(o) === g.label);
        if (!rows.length) return null;
        return (
          <section key={g.label} className="flex flex-col gap-2">
            <h2 className="text-sm font-medium text-muted-foreground">{g.label}</h2>
            {rows.map(({ o, i }) => {
              const item = o.item_id ? entry.items[o.item_id] : undefined;
              const title =
                o.op === "append_to_note" ? `Add to “${entry.notes[o.note_id] || o.title || "a note"}”`
                : o.op === "create_note" ? `New note: ${o.title || "untitled"}`
                : o.rename || item?.title || o.title || o.new_project_name || o.text;
              return (
                <label key={i} className="flex gap-3 rounded-lg border p-3">
                  {entry.status === "needs_review" && (
                    <Checkbox checked={ticked[i] ?? false} className="mt-1"
                      onCheckedChange={(v) => setTicked((t) => t.map((x, j) => (j === i ? Boolean(v) : x)))} />
                  )}
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <p className="font-medium">
                      {o.confidence === "low" && <span className="mr-1 text-brand">?</span>}
                      {title}
                    </p>
                    {o.text && o.text !== title && (o.op === "create_note" || o.op === "append_to_note"
                      ? <Markdown text={o.text} className="md-compact text-sm" />
                      : o.op === "plan_today" && o.text.includes("\n")        // points, one per line: a wrapped line would look like the next one
                        ? <ul className="list-disc pl-4 text-sm">{o.text.split("\n").filter((l) => l.trim()).map((l, j) => <li key={j}>{l}</li>)}</ul>
                        : <p className="whitespace-pre-wrap text-sm">{o.text}</p>)}
                    <div className="flex flex-wrap gap-1">
                      {projectName(o) && <Badge variant="secondary">{projectName(o)}</Badge>}
                      {o.project_id && o.new_project_name && o.new_project_name.toLowerCase() !== projectName(o).toLowerCase() && (
                        <Badge variant="outline">heard as “{o.new_project_name}”</Badge>
                      )}
                      {o.rename && item && entry.status !== "applied" && (      // applied, its task has the new title
                        <Badge variant="outline" className="h-auto max-w-full rounded-xl py-px wrap-anywhere whitespace-normal">was “{item.title}”</Badge>
                      )}
                      {o.op === "reschedule_item" && o.due_date && (
                        <Badge variant="outline">→ {day(o.due_date)}{item?.due && entry.status !== "applied" ? ` (was ${day(item.due)})` : ""}</Badge>
                      )}
                      {o.op !== "reschedule_item" && o.due_date && <Badge variant="outline">by {day(o.due_date)}</Badge>}
                      {o.occurred_on && o.occurred_on !== entry.entry_day && <Badge variant="outline">{day(o.occurred_on)}</Badge>}
                      {o.committed_to && <Badge variant="outline">for {o.committed_to}</Badge>}
                    </div>
                    {o.why && <p className="text-sm text-muted-foreground">Why: {o.why}{o.reopen_if ? ` · reopen if ${o.reopen_if}` : ""}</p>}
                    {o.evidence && <p className="text-xs italic text-muted-foreground">“{o.evidence}”</p>}
                  </div>
                </label>
              );
            })}
          </section>
        );
      })}

      {entry.status === "needs_review" && (
        <>
          <Button className="sticky bottom-24 h-14 text-base shadow-lg" disabled={busy} onClick={apply}>
            {busy ? <><Mark kind="line" size={18} busy /> Applying…</> : ops.length === 0 ? "Save to timeline" : `Apply ${count} change${count === 1 ? "" : "s"}`}
          </Button>
          <Button variant="outline" className="h-12" disabled={busy} onClick={archive}>
            Archive (don&apos;t save)
          </Button>
        </>
      )}
      {entry.status === "archived" && (
        <p className="text-sm text-muted-foreground">Archived. Nothing from it went on the timeline.</p>
      )}
      {entry.status === "applied" && (
        <Link href={entry.entry_day ? `/timeline?day=${entry.entry_day}` : "/timeline"} className="text-center text-sm underline">See it on the timeline</Link>
      )}
      {message && <p className="text-sm text-destructive">{message}</p>}
      {transcriptBlock}
    </Shell>
  );
}

/**
 * In a trial's last 3 days (his note of 14 Nov): one quiet line, and right after he spoke, Saxi says it once a day on
 * this device, after her answer and questions (lib/voice-turns.ts). The clip: tools/make-voice-lines.ts.
 */
function TrialLine({ endsAt, autoPlay }: { endsAt: string; autoPlay: boolean }) {
  useEffect(() => {
    if (!autoPlay) return;
    const key = `saxi:trial-line:${localDay()}`;
    try { if (localStorage.getItem(key)) return; } catch { /* private window: say it */ }
    const turn = takeTurn();
    const a = new Audio("/voice/trial-ending.mp3");
    turn.play(a).then((played) => { if (played) try { localStorage.setItem(key, "1"); } catch { /* fine */ } }, () => {});
    return () => { turn.cancel(); a.pause(); };
  }, [autoPlay]);
  const when = inDays(localDay(new Date(endsAt)), localDay()) ?? "today";
  return <p className="text-sm text-muted-foreground">Your trial ends {when}. Reply to the email from Saxi to keep going.</p>;
}

/** Sakshi's answer: the words, and her voice. Plays by itself only right after he spoke; the button replays. */
function ReplyCard({ id, text, autoPlay }: { id: string; text: string; autoPlay: boolean }) {
  const [state, setState] = useState<"loading" | "playing" | "ready" | "error">("loading");
  const audio = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    let live = true;
    let url = "";
    const turn = takeTurn();   // the answer speaks first; Saxi's questions wait for it
    fetch(`/api/entries/${id}/reply`)
      .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(String(res.status)))))
      .then((blob) => {
        if (!live) return;
        url = URL.createObjectURL(blob);
        const a = new Audio(url);
        a.onpause = () => setState("ready");
        audio.current = a;
        setState("ready");
        if (!autoPlay) return turn.cancel();
        turn.play(a).then((played) => { if (played && live) setState("playing"); }, () => {});   // the browser blocked it: a tap plays it
      })
      .catch(() => { turn.cancel(); if (live) setState("error"); });
    return () => {
      live = false;
      turn.cancel();
      audio.current?.pause();
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, autoPlay]);

  const toggle = () => {
    const a = audio.current;
    if (!a) return;
    a.currentTime = 0;
    if (state === "playing") {
      a.pause();
      return setState("ready");
    }
    playNow(a).then(() => setState("playing"), () => setState("error"));
  };

  return (
    <div className="flex gap-3 rounded-lg border border-primary/40 p-3">
      <button
        type="button"
        onClick={toggle}
        disabled={state === "loading" || state === "error"}
        aria-label={state === "playing" ? "Stop" : "Play Saxi's answer (AI voice)"}
        className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-40"
      >
        {state === "loading" ? <LoaderCircleIcon className="size-5 animate-spin" />
          : state === "playing" ? <SquareIcon className="size-4" /> : <Volume2Icon className="size-5" />}
      </button>
      <div className="min-w-0">
        <p className="text-xs font-medium text-muted-foreground" aria-label="Saxi, an AI answer">Saxi<AiMark place="answer" shown={text} entryId={id} /></p>   {/* EU AI Act Art. 50 */}
        <p>{text}</p>
        {state === "error" && <p className="mt-1 text-xs text-muted-foreground">The voice didn&apos;t come through this time.</p>}
      </div>
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-4 px-4 py-6">{children}</main>;
}
