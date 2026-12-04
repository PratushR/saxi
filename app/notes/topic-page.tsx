"use client";

import { useState } from "react";
import { CopyIcon, DownloadIcon, EllipsisIcon, LibraryIcon } from "lucide-react";
import { safeName, summaryMarkdown, topicAsMarkdown } from "@/lib/notes/markdown";
import { notesIn, outline, titleOf, type Topic } from "@/lib/notes/model";
import { copy, download, linkActions } from "./actions";
import type { Ctx } from "./home";
import { Markdown } from "./markdown-view";
import { dayOf, dayWord, Header, IconButton, MenuRow, NoteRow, Section, Sheet, SheetTitle, TopicRow } from "./ui";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** A topic (or thread): the librarian's summary on top, then its notes. ⋯ copies or downloads all of it as Markdown. */
export function TopicPage({ ctx, topic }: { ctx: Ctx; topic: Topic }) {
  const [menu, setMenu] = useState(false);
  const notes = notesIn(ctx.lib, topic);
  const subtopics = outline(ctx.lib).find((o) => o.topic.id === topic.id)?.subtopics ?? [];
  const parent = ctx.lib.topics.find((t) => t.id === topic.parent_id);
  const last = notes[0]?.updated_at ?? topic.updated_at;
  const doc = () => topicAsMarkdown(topic.name, summaryMarkdown(topic.summary),
    notes.map((n) => ({ title: titleOf(ctx.lib, n), body: n.body, day: dayOf(n.updated_at) })),
    `Summary by the librarian, from ${plural(topic.sources.length, "note")}`);

  return (
    <div className="pb-24">
      <Header crumb={parent?.name ?? "Notes"} onBack={ctx.back}>
        <IconButton label="More" onClick={() => setMenu(true)}><EllipsisIcon /></IconButton>
      </Header>
      <div className="px-5">
        {topic.kind === "thread" && <p className="text-xs font-semibold tracking-wider text-brand uppercase">Thread</p>}
        <h1 className="text-[26px] leading-tight font-semibold tracking-tight">{topic.name}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {plural(notes.length + subtopics.reduce((n, x) => n + x.count, 0), "note")}{subtopics.length > 0 && ` in ${plural(subtopics.length, "subtopic")}`} · updated {dayWord(last)}
        </p>
      </div>
      {subtopics.length > 0 && (
        <Section title="Subtopics">
          {subtopics.map((s) => <TopicRow key={s.topic.id} name={s.topic.name} count={s.count} last={s.last} onOpen={() => ctx.go({ kind: "topic", id: s.topic.id })} />)}
        </Section>
      )}
      {topic.summary.trim() && (
        <section aria-label="Summary" className="mx-4 mt-4 rounded-2xl bg-muted px-4 py-3">
          <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
            <LibraryIcon className="size-3.5" /> Summary
          </p>
          <Markdown text={summaryMarkdown(topic.summary)} className="md-compact" {...linkActions(ctx)} />
          <p className="mt-2 text-xs text-muted-foreground">
            By the librarian, from {plural(topic.sources.length, "note")}{topic.summary_at && ` · ${dayWord(topic.summary_at)}`}
          </p>
        </section>
      )}
      {(notes.length > 0 || !subtopics.length) && <Section title="Notes">
        {notes.map((n) => (
          <NoteRow key={n.id} lib={ctx.lib} note={n} onOpen={() => ctx.go({ kind: "note", id: n.id })} onArchive={() => ctx.archive(n)} canRetry={ctx.canRetry(n.id)} onRetry={ctx.retry} />
        ))}
        {!notes.length && <p className="py-4 text-muted-foreground">No notes here right now.</p>}
      </Section>}
      {menu && (
        <Sheet label={topic.name} onClose={() => setMenu(false)}>
          <SheetTitle hint="The summary and every note, in one Markdown document">{topic.name}</SheetTitle>
          <MenuRow icon={CopyIcon} label="Copy topic as Markdown" onClick={() => { void copy(ctx, doc(), topic.name); setMenu(false); }} />
          <MenuRow icon={DownloadIcon} label="Download .md" onClick={() => { download(`${safeName(topic.name)}.md`, doc()); setMenu(false); }} />
        </Sheet>
      )}
    </div>
  );
}
