// Builds the extraction user message: NOW, the calendar, projects, open items, notes, recent summaries,
// what he already recorded since the last debrief, then the transcript. Pure, so evals and the pipeline
// produce identical prompts.
import { briefBlock } from "@/lib/brief";
import { isChecklist } from "@/lib/notes/model";
import { calendarBlock, localDay, nowLine, shortDay, timeOfDay } from "@/lib/time";

export type EntryKind = "debrief" | "quick" | "catch_up" | "plan" | "review";

export type NoteDigest = { id: string; title: string; checklist: boolean; text: string };

/** What he recorded between the last debrief and this one: so he never has to say it twice. */
export type DaySoFar = {
  since: string;                                   // ISO; the last debrief, or the start of today
  sessions: { start: string; minutes: number; project: string; by: "you" | "pc"; title: string; words: string }[];
  ticked: string[];                                // tasks he ticked in Tasks or with the timer
  notes: { id: string; title: string; made: boolean }[];   // made or edited; their text is in NOTES
};

export type ExtractionContext = {
  now: Date;
  kind: EntryKind;
  projects: { id: string; name: string; aliases: string[]; description?: string | null }[];
  openItems: {
    id: string; title: string; project: string; due: string; kind: string; committed_to: string; times_pushed: number;
  }[];
  notes: NoteDigest[];
  recentSummaries: { day: string; summary: string }[];
  day?: DaySoFar;
  brief?: string;                                  // Saxi's brief (settings.brief)
  review?: string;                                 // the review he's talking through (kind "review"), as text
};

/** How many times Saxi asked and he answered, in a transcript (the answer route appends each round). */
export const answerRounds = (transcript: string) => (transcript.match(/^Saxi asked: /gm) ?? []).length;

/** The SINCE THE LAST DEBRIEF block: one line per session, task and note. */
export function dayBlock(d: DaySoFar | undefined, now: Date): string {
  if (!d || (!d.sessions.length && !d.ticked.length && !d.notes.length)) return "SINCE THE LAST DEBRIEF: (nothing recorded)";
  const when = (iso: string) => `${localDay(new Date(iso)) === localDay(now) ? "" : `${shortDay(localDay(new Date(iso)))} `}${timeOfDay(iso)}`;
  const lines = [`SINCE THE LAST DEBRIEF (${when(d.since)} → now), already recorded:`];
  if (d.sessions.length) {
    lines.push("Sessions:");
    for (const s of d.sessions) {
      const what = s.by === "you" ? (s.words ? `his words: "${s.words}"` : `titled "${s.title}"`) : `PC saw: "${s.title}"`;
      lines.push(`- ${when(s.start)}, ${s.minutes} min, ${s.project || "no project"}, ${what}`);
    }
  }
  if (d.ticked.length) lines.push(`Tasks ticked: ${d.ticked.map((t) => `"${t}"`).join(", ")}`);
  if (d.notes.length) lines.push(`Notes ${d.notes.map((n) => `${n.made ? "made" : "edited"}: "${n.title}" (${n.id})`).join("; ")}`);
  return lines.join("\n");
}

/** A note as the model sees it: enough of the start to tell its topic. Empty notes are left out. */
export function noteDigest(n: { id: string; title: string; body: string }): NoteDigest | null {
  const text = n.body.trim();
  if (!n.title.trim() && !text) return null;
  return { id: n.id, title: n.title.trim(), checklist: isChecklist(n.body), text: text.slice(0, 300) };
}

export function buildUserMessage(ctx: ExtractionContext, transcript: string): string {
  const summaries = ctx.recentSummaries.length
    ? ctx.recentSummaries.map((s) => `${s.day}: ${s.summary}`).join("\n")
    : "(none yet)";
  return [
    nowLine(ctx.now),
    `ENTRY KIND: ${ctx.kind}`,
    "CALENDAR (resolve every relative date against this list):",
    calendarBlock(localDay(ctx.now)),
    `ACTIVE PROJECTS: ${JSON.stringify(ctx.projects)}`,
    `OPEN ITEMS (max 150, most recently touched first): ${JSON.stringify(ctx.openItems.slice(0, 150))}`,
    `NOTES (max 200, most recently edited first; text is the start of each note): ${JSON.stringify(ctx.notes.slice(0, 200))}`,
    briefBlock(ctx.brief),
    `RECENT SUMMARIES:\n${summaries}`,
    dayBlock(ctx.day, ctx.now),
    ...(ctx.review ? [`REVIEW HE IS TALKING THROUGH:\n${ctx.review}`] : []),
    `TRANSCRIPT:\n"""\n${transcript.trim()}\n"""`,
  ].join("\n");
}
