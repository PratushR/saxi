"use client";

import { useState } from "react";
import { LibraryIcon } from "lucide-react";
import { dayOfWeek, localDay } from "@/lib/time";
import { cn } from "@/lib/utils";
import type { Ask } from "./use-librarian";
import { Sheet, SheetTitle } from "./ui";

/**
 * The librarian's questions (his note of 7 Nov): merges, archives and renames of notes, topics and projects it won't
 * make without a yes. A quiet card at the top of Notes Home while any are open; on his sort day (Settings) it glows.
 */
export function SortCard({ asks, sortDay, answer }: {
  asks: Ask[]; sortDay: number; answer: (ids: string[], said: "yes" | "no") => Promise<string | null>;
}) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  if (!asks.length && !open) return null;
  const glow = dayOfWeek(localDay()) === sortDay;
  const say = async (ids: string[], said: "yes" | "no") => {
    setMessage(await answer(ids, said));
    if (asks.length <= ids.length) setOpen(false);
  };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}
        className={cn("mx-4 mt-1 mb-2 flex w-[calc(100%-2rem)] items-center gap-3 rounded-2xl border bg-background px-4 py-3 text-left", glow && "sort-halo")}>
        <LibraryIcon className="size-5 shrink-0 text-brand" aria-hidden />
        <span className="flex-1 font-medium">{asks.length} to sort</span>
      </button>
      {open && (
        <Sheet label="To sort" onClose={() => setOpen(false)}>
          <SheetTitle hint="Yes is done tonight. No, and it won't ask again.">The librarian asks</SheetTitle>
          {message && <p role="alert" className="px-3 pb-2 text-sm text-muted-foreground">That answer didn&apos;t go through. {message}</p>}
          <ul className="px-3">
            {asks.map((a) => (
              <li key={a.id} className="border-t py-3 first:border-t-0">
                <p className="text-[15px]">{a.question}</p>
                {a.why && <p className="pt-0.5 text-sm text-muted-foreground">{a.why}</p>}
                <div className="flex gap-2 pt-2">
                  <button type="button" onClick={() => void say([a.id], "yes")} className="h-10 flex-1 rounded-xl bg-primary font-medium text-primary-foreground">Yes</button>
                  <button type="button" onClick={() => void say([a.id], "no")} className="h-10 flex-1 rounded-xl bg-muted font-medium">No</button>
                </div>
              </li>
            ))}
          </ul>
          {asks.length > 1 && (
            <div className="px-3 pt-2 pb-1">
              <button type="button" onClick={() => void say(asks.map((a) => a.id), "yes")} className="h-11 w-full rounded-xl border font-medium">Yes to all {asks.length}</button>
            </div>
          )}
        </Sheet>
      )}
    </>
  );
}
