"use client";

import Link from "next/link";
import { useState } from "react";
import { CheckIcon, ChevronLeftIcon, LoaderCircleIcon } from "lucide-react";
import { AskAnswer } from "@/components/ask-answer";
import { dayLabel, localDay } from "@/lib/time";
import { cn } from "@/lib/utils";
import { Markdown } from "@/app/notes/markdown-view";

type Goal = { title: string; due_date: string; on: boolean };
const FIRST = "What do you want the next three months to bring?";

/**
 * Set your goals with Saxi (Upgrades A10, offered in Tasks after a week of use): Saxi asks, out loud and in writing,
 * he answers by voice or typing, Saxi picks the next question (at most 5), then shows the goals and a "Goals and
 * plan" note. Nothing is saved until he looks them over.
 */
export default function GoalsPage() {
  const [qa, setQa] = useState<{ q: string; a: string }[]>([]);
  const [question, setQuestion] = useState(FIRST);
  const [thinking, setThinking] = useState(false);
  const [proposal, setProposal] = useState<{ goals: Goal[]; note: { title: string; body: string } } | null>(null);
  const [keepNote, setKeepNote] = useState(true);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const turn = async (answers: { q: string; a: string }[], finish = false): Promise<string | null> => {
    setThinking(true);
    const res = await fetch("/api/goals/next", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ qa: answers, finish }) });
    const r = await res.json().catch(() => ({}));
    setThinking(false);
    if (!res.ok) return r.error ?? "That didn't go through. Try again in a moment.";
    if (r.done) setProposal({ goals: (r.goals ?? []).map((g: { title: string; due_date: string }) => ({ ...g, on: true })), note: { title: r.note_title, body: r.note_body } });
    else setQuestion(r.question);
    return null;
  };

  const save = async () => {
    if (!proposal) return;
    setProblem(null);
    const res = await fetch("/api/goals/apply", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        goals: proposal.goals.filter((g) => g.on).map((g) => ({ title: g.title, due_date: g.due_date || null })),
        note: keepNote && proposal.note.body.trim() ? proposal.note : null,
      }),
    });
    if (!res.ok) return setProblem((await res.json().catch(() => ({}))).error ?? "That didn't go through.");
    setSaved(true);
  };

  const today = localDay();
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-4 px-4 pt-3 pb-10">
      <Link href="/time/tasks" className="-ml-1.5 flex w-fit items-center gap-0.5 rounded-lg py-1 pr-2 text-sm text-muted-foreground hover:text-foreground">
        <ChevronLeftIcon className="size-4" />Tasks
      </Link>
      <h1 className="text-2xl font-semibold tracking-tight">Your goals, with Saxi</h1>

      {qa.length > 0 && !proposal && (
        <ol className="flex flex-col gap-3 text-sm">
          {qa.map((x, i) => (
            <li key={i} className="flex flex-col gap-0.5">
              <span className="text-muted-foreground">{x.q}</span>
              <span className="line-clamp-3">{x.a}</span>
            </li>
          ))}
        </ol>
      )}

      {!proposal && (thinking ? (
        <p className="flex items-center gap-2 py-6 text-muted-foreground"><LoaderCircleIcon className="size-4 animate-spin" />Saxi is listening back…</p>
      ) : (
        <>
          <AskAnswer key={question} label={`Question ${qa.length + 1} of up to 5`} questions={[question]}
            speakUrl={`/api/goals/speak?q=${encodeURIComponent(question)}`}
            onSend={async (a) => { const next = [...qa, { q: question, a }]; setQa(next); return turn(next); }} />
          {qa.length >= 2 && (
            <button type="button" onClick={() => void turn(qa, true).then((p) => p && setProblem(p))} className="text-sm font-medium text-brand">
              That&apos;s enough: make my goals
            </button>
          )}
        </>
      ))}

      {proposal && !saved && (
        <>
          <section className="flex flex-col gap-2">
            <h2 className="text-[15px] font-semibold">Goals</h2>
            {proposal.goals.map((g, i) => (
              <button key={i} type="button" role="checkbox" aria-checked={g.on}
                onClick={() => setProposal({ ...proposal, goals: proposal.goals.map((x, j) => (j === i ? { ...x, on: !x.on } : x)) })}
                className="flex items-start gap-3 rounded-xl border p-3 text-left">
                <span className={cn("mt-0.5 grid size-5 shrink-0 place-items-center rounded-md border-[1.75px]", g.on ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground")}>
                  {g.on && <CheckIcon className="size-3.5" strokeWidth={3} />}
                </span>
                <span className="min-w-0">
                  <span className="block font-medium">{g.title}</span>
                  {g.due_date && <span className="block text-sm text-muted-foreground">by {dayLabel(g.due_date, today)}</span>}
                </span>
              </button>
            ))}
            {!proposal.goals.length && <p className="text-sm text-muted-foreground">No goals came out of it. Keep the note, or start again.</p>}
          </section>
          {proposal.note.body.trim() && (
            <section className="flex flex-col gap-2">
              <button type="button" role="checkbox" aria-checked={keepNote} onClick={() => setKeepNote(!keepNote)} className="flex items-center gap-3 text-left">
                <span className={cn("grid size-5 shrink-0 place-items-center rounded-md border-[1.75px]", keepNote ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground")}>
                  {keepNote && <CheckIcon className="size-3.5" strokeWidth={3} />}
                </span>
                <span className="text-[15px] font-semibold">Note: {proposal.note.title}</span>
              </button>
              <div className="rounded-2xl bg-muted px-4 py-3"><Markdown text={proposal.note.body} className="md-compact text-sm" /></div>
            </section>
          )}
          <button type="button" onClick={() => void save()} className="h-12 rounded-2xl bg-primary font-medium text-primary-foreground">
            Save {proposal.goals.filter((g) => g.on).length} goals{keepNote && proposal.note.body.trim() ? " and the note" : ""}
          </button>
        </>
      )}

      {saved && (
        <p role="status" className="rounded-2xl bg-muted px-4 py-3">
          Saved. Your goals are in More → Upcoming{keepNote ? ", and the note is in Hive under New" : ""}.
        </p>
      )}
      {problem && <p role="alert" className="text-sm text-muted-foreground">{problem}</p>}
    </main>
  );
}
