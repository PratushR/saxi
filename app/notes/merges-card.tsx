"use client";

import { useState } from "react";
import { MergeIcon } from "lucide-react";
import { localDay } from "@/lib/time";
import { mergesToReview, type Merge } from "@/lib/notes/merges";
import { Sheet, SheetTitle } from "./ui";

/**
 * The librarian's merges of the week (his note of 9 Nov: "it does give them the control, but it doesn't stop them").
 * Wednesday to Friday a card at the top of Notes Home; each merge has Keep and Undo. Answering them all closes it; on
 * Saturday it's gone either way and the merges simply stay.
 */
export function MergesCard({ merges, review }: { merges: Merge[]; review: (id: string, said: "keep" | "undo") => Promise<string | null> }) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const shown = mergesToReview(merges, localDay());
  if (!shown.length && !open) return null;
  const say = async (ids: string[], said: "keep" | "undo") => {
    const why = (await Promise.all(ids.map((id) => review(id, said)))).find(Boolean) ?? null;
    setMessage(why);
    if (!why && shown.length <= ids.length) setOpen(false);
  };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}
        className="sort-halo mx-4 mt-1 mb-2 flex w-[calc(100%-2rem)] items-center gap-3 rounded-2xl border bg-background px-4 py-3 text-left">
        <MergeIcon className="size-5 shrink-0 text-brand" aria-hidden />
        <span className="flex-1 font-medium">{shown.length} merged this week</span>
      </button>
      {open && (
        <Sheet label="Merged this week" onClose={() => setOpen(false)}>
          <SheetTitle hint="Every word is kept. Undo puts both notes back.">Merged this week</SheetTitle>
          {message && <p role="alert" className="px-3 pb-2 text-sm text-muted-foreground">That didn&apos;t go through. {message}</p>}
          <ul className="px-3">
            {shown.map((m) => (
              <li key={m.id} className="border-t py-3 first:border-t-0">
                <p className="text-[15px]">{m.into_title}</p>
                <p className="pt-0.5 text-sm text-muted-foreground">+ {m.from_title}</p>
                <div className="flex gap-2 pt-2">
                  <button type="button" onClick={() => void say([m.id], "keep")} className="h-10 flex-1 rounded-xl bg-primary font-medium text-primary-foreground">Keep</button>
                  <button type="button" onClick={() => void say([m.id], "undo")} className="h-10 flex-1 rounded-xl bg-muted font-medium">Undo</button>
                </div>
              </li>
            ))}
          </ul>
          {shown.length > 1 && (
            <div className="px-3 pt-2 pb-1">
              <button type="button" onClick={() => void say(shown.map((m) => m.id), "keep")} className="h-11 w-full rounded-xl border font-medium">Looks good</button>
            </div>
          )}
        </Sheet>
      )}
    </>
  );
}
