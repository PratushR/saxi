"use client";

import { useState } from "react";
import { CheckIcon, LoaderCircleIcon } from "lucide-react";
import { localDay, shortDay, weekday } from "@/lib/time";

/** The tap: says which day is filled now, or why it didn't go through (no connection counts too). */
export async function fill(reviewId: string): Promise<{ done: string } | { error: string }> {
  const res = await fetch(`/api/review/${reviewId}/picks`, { method: "POST" }).catch(() => null);
  const body = await res?.json().catch(() => null);
  if (!res?.ok || !body) return { error: body?.error ?? "That didn't go through. Try again in a moment." };
  return { done: body.day === localDay() ? "Picked for today. They're on Today and in Tasks." : `Picked for ${shortDay(body.day)}.` };
}

/**
 * One tap fills `day`, the one its heading names, with the review's suggested picks (the same picks Tasks and Today show).
 * `today` comes from the page too: this is drawn on the server first, which doesn't know their time zone here.
 */
export function MakePicks({ reviewId, count, day, today }: { reviewId: string; count: number; day: string; today: string }) {
  const [state, setState] = useState<"idle" | "busy" | { done: string } | { error: string }>("idle");
  const label = day <= today ? "Make these today's picks" : `Make these ${weekday(day)}'s ${count === 3 ? "3" : "picks"}`;
  if (typeof state === "object" && "done" in state) {
    return (
      <p role="status" className="mt-3 flex items-center gap-2 rounded-2xl bg-muted px-4 py-3 text-sm">
        <CheckIcon className="size-4 text-brand" />{state.done}
      </p>
    );
  }
  return (
    <>
      <button type="button" disabled={state === "busy"}
        onClick={async () => {
          setState("busy");
          setState(await fill(reviewId));
        }}
        className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-primary font-medium text-primary-foreground disabled:opacity-70">
        {state === "busy" && <LoaderCircleIcon className="size-4 animate-spin" />}{label}
      </button>
      {typeof state === "object" && "error" in state && <p role="alert" className="mt-2 text-sm text-muted-foreground">{state.error}</p>}
    </>
  );
}
