// The librarian's questions (his note of 7 Nov; table librarian_asks), for any user: archives and renames of notes
// and topics, merges and archives of projects. They never apply without a yes: asked here, answered on the To sort
// card, applied by the next run. Note merges left this queue on 14 Nov (his note of 9 Nov): the librarian makes them
// itself and Notes Home shows the week's merges Wednesday to Friday (note_merges). Shared by tools/asks.ts and the
// in-app night run.
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { PlanOp } from "@/lib/notes/librarian";

const id = z.guid();
const NotesOp = PlanOp.refine((o) => o.op === "archive" || o.op === "archive_topic" || (o.op === "topic" && o.id !== undefined),
  "only archive, archive_topic or a topic rename (a topic op with its id) waits for a yes; merges apply on their own");
const ProjectsOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("merge_project"), from: id, into: id }),
  z.object({ op: z.literal("archive_project"), project: id }),
]);
export const NewAsk = z.discriminatedUnion("area", [
  z.object({ area: z.literal("notes"), question: z.string().min(5).max(200), why: z.string().max(300).optional(), op: NotesOp }),
  z.object({ area: z.literal("projects"), question: z.string().min(5).max(200), why: z.string().max(300).optional(), op: ProjectsOp }),
]);
export type NewAsk = z.infer<typeof NewAsk>;

/** One key per change, so the same question is never asked twice and a "no" stays a no. */
export function askKey(a: { op: { op: string } & Record<string, unknown> }): string {
  const o = a.op as Record<string, string> & { op: string; name: string };
  switch (o.op) {
    case "merge": return `merge:${o.from}:${o.into}`;
    case "archive": return `archive:${o.note_id}`;
    case "archive_topic": return `archive_topic:${o.topic}`;
    case "topic": return `rename_topic:${o.id}:${o.name.toLowerCase()}`;
    case "merge_project": return `merge_project:${o.from}:${o.into}`;
    case "archive_project": return `archive_project:${o.project}`;
    default: throw new Error(`not a question: ${o.op}`);
  }
}

/** Adds questions; one asked before is skipped. Returns how many were new. */
export async function addAsks(db: SupabaseClient, userId: string, asks: NewAsk[]) {
  if (!asks.length) return 0;
  const rows = asks.map((a) => ({ user_id: userId, area: a.area, key: askKey(a), question: a.question, why: a.why ?? null, op: a.op }));
  const { data, error } = await db.from("librarian_asks").upsert(rows, { onConflict: "user_id,key", ignoreDuplicates: true }).select("id");
  if (error) throw error;
  return data.length;
}

/**
 * Applies every yes not applied yet, one at a time; one that no longer fits (the note or project changed since) is
 * marked with why and not tried again. A note merge said yes to before merges left the queue counts as kept on the
 * Wednesday card (he already chose it). Returns a line per question.
 */
export async function applyYes(db: SupabaseClient, userId: string, dry = false) {
  const { data, error } = await db.from("librarian_asks").select("*").eq("user_id", userId).eq("answer", "yes").is("applied_at", null).order("created_at");
  if (error) throw error;
  const lines: string[] = [];
  for (const r of data ?? []) {
    let outcome = "applied";
    try {
      if (dry) { lines.push(`would apply: ${r.question}`); continue; }
      if (r.area === "notes") {
        const { data: run, error: e } = await db.rpc("apply_librarian_plan", { p_user: userId, p_plan: { meta: { workflow: "note-lib asks", model: "his yes" }, ops: [r.op] } });
        if (e) throw e;
        if (r.op.op === "merge") {
          await db.from("note_merges").update({ answer: "keep", answered_at: new Date().toISOString(), outcome: "said yes before it merged" }).eq("run_id", run.run_id);
        }
      } else if (r.op.op === "merge_project") {
        // merge_projects only checks the two share an owner, and this is the server key: both must be this person's.
        const mine = await db.from("projects").select("id", { count: "exact", head: true }).eq("user_id", userId).in("id", [r.op.from, r.op.into]);
        if (mine.error) throw mine.error;
        if (mine.count !== 2) throw new Error("one of the two projects is gone");
        const { error: e } = await db.rpc("merge_projects", { p_from: r.op.from, p_into: r.op.into });
        if (e) throw e;
      } else {
        const { count } = await db.from("items").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("project_id", r.op.project).eq("status", "open");
        if (count) throw new Error(`it has ${count} open task${count === 1 ? "" : "s"}`);
        const { error: e } = await db.from("projects").update({ status: "done" }).eq("id", r.op.project).eq("user_id", userId);
        if (e) throw e;
      }
    } catch (e) {
      outcome = `not applied: ${e instanceof Error ? e.message : String(e)}`;
    }
    await db.from("librarian_asks").update({ applied_at: new Date().toISOString(), outcome }).eq("id", r.id);
    lines.push(`${outcome === "applied" ? "✓" : "–"} ${r.question}${outcome === "applied" ? "" : ` (${outcome})`}`);
  }
  return lines;
}

/**
 * Note merges still waiting on a yes from before 14 Nov: made now, like any other merge, so they show on the
 * Wednesday card with Keep / Undo. The question is closed with what happened.
 */
export async function mergeOpenAsks(db: SupabaseClient, userId: string) {
  const { data, error } = await db.from("librarian_asks").select("id, question, op").eq("user_id", userId).eq("area", "notes")
    .is("answer", null).eq("op->>op", "merge");
  if (error) throw error;
  const lines: string[] = [];
  for (const r of data ?? []) {
    const { error: e } = await db.rpc("apply_librarian_plan", { p_user: userId, p_plan: { meta: { workflow: "note-lib merges", model: "his 9 Nov rule" }, ops: [r.op] } });
    const outcome = e ? `not applied: ${e.message}` : "merged on its own";
    await db.from("librarian_asks").update({ answer: "yes", answered_at: new Date().toISOString(), applied_at: new Date().toISOString(), outcome }).eq("id", r.id);
    lines.push(`${e ? "–" : "✓"} ${r.question}${e ? ` (${outcome})` : ""}`);
  }
  return lines;
}
