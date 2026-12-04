// "Settings offers a full export of entries and events as JSON and Markdown" (BUILD_PLAN "Security, privacy").
// The Markdown is the ledger as a document: open tasks, then every day, newest first.
import { formatDuration, shortDay } from "@/lib/time";

type Event = { occurred_on: string; type: string; text: string; project_id: string | null; meta: Record<string, unknown> | null };
type Entry = { entry_day: string | null; summary: string | null; status: string };
type Item = { title: string; project_id: string | null; due_date: string | null; kind: string; committed_to: string | null };

const LABEL: Record<string, string> = {
  done: "Done", progress: "Progress", created: "New", pushed: "Moved", blocked: "Blocked", unblocked: "Unblocked",
  dropped: "Dropped", decision: "Decided", win: "Win", idea: "Idea", note: "Note", meeting: "Meeting",
};
const str = (v: unknown) => (typeof v === "string" ? v : "");
const year = (day: string) => `${shortDay(day)} ${day.slice(0, 4)}`;

export function ledgerMarkdown(d: {
  exportedOn: string;
  projects: { id: string; name: string }[];
  open: Item[];
  events: Event[];
  entries: Entry[];
  tracked: Map<string, [string, number][]>;    // day → [project id or "", seconds]
}): string {
  const name = new Map(d.projects.map((p) => [p.id, p.name]));
  const project = (id: string | null) => (id ? name.get(id) ?? "" : "");
  // The AI note marks AI-written parts in the file itself (EU AI Act Art. 50(2)).
  const out = [`# Saxi ledger`, ``, `Exported ${year(d.exportedOn)}. Transcripts, summaries and tasks in this file were written by AI from what you said.`, ``];

  if (d.open.length) {
    out.push(`## Open tasks`, ``);
    for (const t of d.open) {
      const meta = [project(t.project_id), t.due_date && `due ${t.due_date}`, t.kind === "commitment" && (t.committed_to ? `promise to ${t.committed_to}` : "promise")].filter(Boolean);
      out.push(`- [ ] ${t.title}${meta.length ? ` · ${meta.join(" · ")}` : ""}`);
    }
    out.push(``);
  }

  const days = [...new Set([...d.events.map((e) => e.occurred_on), ...d.entries.flatMap((e) => (e.entry_day ? [e.entry_day] : [])), ...d.tracked.keys()])]
    .sort().reverse();
  for (const day of days) {
    const events = d.events.filter((e) => e.occurred_on === day);
    const entries = d.entries.filter((e) => e.entry_day === day && e.status === "applied" && e.summary);
    const tracked = d.tracked.get(day) ?? [];
    if (!events.length && !entries.length && !tracked.length) continue;
    out.push(`## ${year(day)}`, ``);
    for (const e of entries) out.push(`> ${e.summary!.replace(/\n+/g, " ")}`, ``);
    if (tracked.length) {
      const total = tracked.reduce((s, [, sec]) => s + sec, 0);
      out.push(`- Time tracked: ${formatDuration(total)} (${tracked.map(([id, sec]) => `${project(id || null) || "No project"} ${formatDuration(sec)}`).join(", ")})`);
    }
    for (const e of events) {
      const m = e.meta ?? {};
      const extra = [
        e.type === "pushed" && str(m.to) ? `→ ${str(m.to)}` : "",
        e.type === "decision" && str(m.why) ? `(because ${str(m.why)}${str(m.reopen_if) ? `; reopen if ${str(m.reopen_if)}` : ""})` : "",
        project(e.project_id) ? `· ${project(e.project_id)}` : "",
      ].filter(Boolean).join(" ");
      out.push(`- ${LABEL[e.type] ?? e.type}: ${e.text}${extra ? ` ${extra}` : ""}`);
    }
    out.push(``);
  }
  return out.join("\n");
}
