"use client";

import { useState } from "react";
import { CheckIcon, LoaderCircleIcon } from "lucide-react";
import { dayLabel, localDay } from "@/lib/time";

/** One tap fills the Monday after the review with its suggested picks (the same picks Tasks and Today show). */
export function MakePicks({ reviewId, count, monday }: { reviewId: string; count: number; monday: string }) {
  const [state, setState] = useState<"idle" | "busy" | { day: string } | { error: string }>("idle");
  const label = monday <= localDay() ? "Make these today's picks" : count === 3 ? "Make these Monday's 3" : "Make these Monday's picks";
  if (typeof state === "object" && "day" in state) {
    return (
      <p role="status" className="mt-3 flex items-center gap-2 rounded-2xl bg-muted px-4 py-3 text-sm">
        <CheckIcon className="size-4 text-brand" />Picked for {dayLabel(state.day, localDay()) === "Today" ? "today" : dayLabel(state.day, localDay())}. They&apos;re on Today and in Tasks.
      </p>
    );
  }
  return (
    <>
      <button type="button" disabled={state === "busy"}
        onClick={async () => {
          setState("busy");
          const res = await fetch(`/api/review/${reviewId}/picks`, { method: "POST" });
          const body = await res.json().catch(() => ({}));
          setState(res.ok ? { day: body.day } : { error: body.error ?? "That didn't go through. Try again in a moment." });
        }}
        className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-primary font-medium text-primary-foreground disabled:opacity-70">
        {state === "busy" && <LoaderCircleIcon className="size-4 animate-spin" />}{label}
      </button>
      {typeof state === "object" && "error" in state && <p role="alert" className="mt-2 text-sm text-muted-foreground">{state.error}</p>}
    </>
  );
}
