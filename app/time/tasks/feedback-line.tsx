"use client";

// "How is Saxi going?" (DEPLOY_PLAN §3.9; lib/feedback.ts decides when): Bad · Fine · Good at the top of Tasks.
// Bad always offers a few words, typed or spoken; Fine and Good offer them half the time and say thanks otherwise.
// A Good from someone 14 or more days in is followed by "share a line on saxi.me?": their words as written, the name
// they choose, and a box to tick. Closing the question counts as asked, so it stays away for a day and a half.
import { useRef, useState } from "react";
import { XIcon } from "lucide-react";
import { DictateButton } from "@/components/dictate-button";
import type { Rating } from "@/lib/feedback";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { feedbackAnswered, type TodayData } from "./today-extras";

type Step = "ask" | "words" | "thanks" | "review" | "line" | "sent" | "gone";

const send = async (url: string, method: string, body: unknown) => {
  const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? "That didn't go through.");
  return json;
};
const chip = "h-9 rounded-full px-3 text-sm font-medium";
const box = "min-w-0 rounded-xl bg-muted p-3 text-base outline-none placeholder:text-muted-foreground";

export function FeedbackLine({ d }: { d: TodayData | null }) {
  const [step, setStep] = useState<Step>("ask");
  const [rating, setRating] = useState<Rating>("fine");
  const [words, setWords] = useState("");
  const [name, setName] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const answerId = useRef<Promise<string | null>>(Promise.resolve(null));

  if (step === "gone" || (step === "ask" && !d?.feedback)) return null;

  const answer = (r: Rating | null) => {
    feedbackAnswered();
    answerId.current = send("/api/feedback", "POST", { rating: r }).then((x) => x.id as string).catch(() => null);
    if (!r) return setStep("gone");
    setRating(r);
    setStep(r === "good" && d?.feedback?.review ? "review" : r === "bad" || d?.feedback?.words ? "words" : "thanks");
  };
  const sendWords = async () => {
    setBusy(true); setProblem("");
    try {
      const id = await answerId.current;
      if (!id) throw new Error("That didn't go through.");
      await send("/api/feedback", "PATCH", { id, words });
      setStep("thanks");
    } catch (e) { setProblem(e instanceof Error ? e.message : "That didn't go through."); }
    setBusy(false);
  };
  const openLine = () => {
    setStep("line");
    void createClient().from("profiles").select("display_name").maybeSingle().then(({ data }) => setName((n) => n || data?.display_name || ""));
  };
  const sendLine = async () => {
    setBusy(true); setProblem("");
    try {
      await send("/api/testimonial", "POST", { words, name, consent: true });
      setStep("sent");
    } catch (e) { setProblem(e instanceof Error ? e.message : "That didn't go through."); }
    setBusy(false);
  };
  const add = (t: string) => setWords((w) => (w.trim() ? `${w.trim()} ${t}` : t));
  const close = (label: string) => (
    <button type="button" aria-label={label} onClick={() => (step === "ask" ? answer(null) : setStep("gone"))}
      className="grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted"><XIcon className="size-4" /></button>
  );

  if (step === "ask") {
    return (
      <div className="flex items-center gap-1.5 border-b py-2 text-sm">
        <span className="min-w-0 flex-1 text-muted-foreground">How is Saxi going?</span>
        {(["bad", "fine", "good"] as const).map((r) => (
          <button key={r} type="button" onClick={() => answer(r)} className={cn(chip, "bg-muted capitalize hover:bg-primary hover:text-primary-foreground")}>{r}</button>
        ))}
        {close("Not now")}
      </div>
    );
  }
  if (step === "thanks" || step === "sent") {
    return <p role="status" className="border-b py-3 text-sm text-muted-foreground">{step === "sent" ? "Thank you. Pratush reads every one before it goes on saxi.me." : "Thank you."}</p>;
  }
  if (step === "review") {
    return (
      <div className="flex items-center gap-1.5 border-b py-2 text-sm">
        <span className="min-w-0 flex-1">Would you share a line on saxi.me?</span>
        <button type="button" onClick={openLine} className={cn(chip, "bg-primary text-primary-foreground")}>Yes</button>
        <button type="button" onClick={() => setStep("gone")} className={cn(chip, "bg-muted")}>Not now</button>
      </div>
    );
  }

  const line = step === "line";
  return (
    <div className="flex flex-col gap-2 border-b py-3">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-sm text-muted-foreground">{line ? "In your own words: what does Saxi do for you?" : rating === "bad" ? "10 seconds to tell us what got in the way?" : "10 seconds to tell us more?"}</span>
        {close("Close")}
      </div>
      <textarea value={words} onChange={(e) => setWords(e.target.value)} rows={3} maxLength={line ? 600 : 2000} aria-label={line ? "Your line" : "Your words"} className={box} />
      {line && (
        <>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} aria-label="Name to show" placeholder="Name to show, like Maya R." className={cn(box, "h-11 py-0")} />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-primary" />
            <span>Show my words and this name on saxi.me. I can remove them any time in Settings.</span>
          </label>
        </>
      )}
      <div className="flex items-start justify-between gap-2">
        <DictateButton onText={add} cleanup />
        <button type="button" disabled={busy || !words.trim() || (line && (!name.trim() || !agreed))} onClick={() => void (line ? sendLine() : sendWords())}
          className="inline-flex h-9 shrink-0 items-center rounded-xl bg-primary px-4 font-medium text-primary-foreground disabled:opacity-60">Send</button>
      </div>
      {problem && <p className="text-sm text-destructive">{problem}</p>}
    </div>
  );
}
