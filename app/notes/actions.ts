"use client";

import { resolveLink } from "@/lib/notes/model";
import type { Ctx } from "./home";

/** Saves text as a file on the phone or laptop (Downloads). */
export function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export async function copy(ctx: Ctx, text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    ctx.say(`${what} copied as Markdown.`);
  } catch {
    ctx.say("Copying didn't go through here. Try Download .md instead.");
  }
}

/** What links inside a note or summary do: open the note, or the note or topic a [[Title]] names. */
export function linkActions(ctx: Ctx) {
  return {
    onNote: (id: string) => ctx.go({ kind: "note", id }),
    onLink: (title: string) => {
      const to = resolveLink(ctx.lib, title);
      if (to && "note" in to) ctx.go({ kind: "note", id: to.note.id });
      else if (to) ctx.go({ kind: "topic", id: to.topic.id });
    },
    canLink: (title: string) => Boolean(resolveLink(ctx.lib, title)),
  };
}
