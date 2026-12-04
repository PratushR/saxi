"use client";

import { tidyLines } from "@/lib/notes/librarian";
import { titleOf } from "@/lib/notes/model";
import { timeOfDay } from "@/lib/time";
import type { Ctx } from "./home";
import type { Run } from "./use-librarian";
import { dayOf, Sheet, SheetTitle } from "./ui";

/** The last tidy in sentences, the older notes it connected new ones to, and Undo, where you only reach it on purpose. */
export function TidySheet({ ctx, run, onUndo, onClose }: { ctx: Ctx; run: Run; onUndo: () => void; onClose: () => void }) {
  const lines = tidyLines(run.plan, run.report.counts ?? {}, (id) => ctx.lib.topics.find((t) => t.id === id)?.name ?? "a topic");
  const name = (id: string) => {
    const n = ctx.lib.notes.find((x) => x.id === id);
    return n ? titleOf(ctx.lib, n) || "a note" : "a note";
  };
  return (
    <Sheet label="Last tidy" onClose={onClose}>
      <SheetTitle hint={run.undone_at ? "This tidy was undone." : "By the librarian (/note-lib in Claude Code)"}>
        Tidied {dayOf(run.ran_at).toLowerCase()}, {timeOfDay(run.ran_at)}
      </SheetTitle>
      <ul className="px-3">
        {lines.map((l) => <li key={l} className="border-t py-2.5 text-[15px] first:border-t-0">{l}</li>)}
        {!lines.length && <li className="py-2.5 text-muted-foreground">Nothing changed.</li>}
      </ul>
      {run.report.connections?.length > 0 && (
        <div className="px-3 pt-3">
          <h3 className="pb-1 text-xs font-medium text-muted-foreground">Connections</h3>
          {run.report.connections.map((c) => (
            <p key={`${c.a}${c.b}`} className="border-t py-2 text-sm first-of-type:border-t-0">
              <button type="button" className="text-left font-medium" onClick={() => { onClose(); ctx.go({ kind: "note", id: c.a }); }}>{name(c.a)}</button>
              {" ↔ "}
              <button type="button" className="text-left font-medium" onClick={() => { onClose(); ctx.go({ kind: "note", id: c.b }); }}>{name(c.b)}</button>
              {c.why && <span className="block text-muted-foreground">{c.why}</span>}
            </p>
          ))}
        </div>
      )}
      {!run.undone_at && (
        <div className="px-3 pt-4">
          <button type="button" disabled={!ctx.online} onClick={onUndo}
            className="text-[15px] font-medium underline underline-offset-4 disabled:no-underline disabled:opacity-50">
            {ctx.online ? "Undo this tidy" : "Undo needs a connection"}
          </button>
        </div>
      )}
    </Sheet>
  );
}
