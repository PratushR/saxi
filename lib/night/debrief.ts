// Notes from debriefs (Upgrades A5; workflows/note-lib.md, Night run A), for any user: every debrief applied since the
// last run, read in full; the plan adds what the notes left out. Shared by tools/debrief-*.ts and the in-app night run.
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

const FIRST_LOOK_MS = 2 * 86_400_000;            // the first run reads the last two days

type Op = { op: string; title?: string; text?: string; note_id?: string };

export async function pullDebriefs(db: SupabaseClient, userId: string) {
  const { data: s, error: sError } = await db.from("settings").select("debrief_notes_until").eq("user_id", userId).maybeSingle();
  if (sError) throw sError;
  const since = s?.debrief_notes_until ?? new Date(Date.now() - FIRST_LOOK_MS).toISOString();

  const { data: entries, error } = await db.from("entries").select("id, kind, entry_day, applied_at, transcript, summary, extraction")
    .eq("user_id", userId).eq("status", "applied").gt("applied_at", since).order("applied_at").limit(20);
  if (error) throw error;
  const ids = (entries ?? []).map((e) => e.id);
  const { data: events, error: eError } = ids.length
    ? await db.from("events").select("entry_id, meta").eq("user_id", userId).eq("type", "note").in("entry_id", ids)
    : { data: [], error: null };
  if (eError) throw eError;
  const noteIds = [...new Set((events ?? []).map((e) => (e.meta as { note_id?: string } | null)?.note_id).filter((id): id is string => Boolean(id)))];
  const { data: notes, error: nError } = noteIds.length
    ? await db.from("notes").select("id, title, body, note_meta(title)").eq("user_id", userId).in("id", noteIds)   // the ids come from rows the person can write (W5)
    : { data: [], error: null };
  if (nError) throw nError;

  return {
    since,
    until: entries?.at(-1)?.applied_at ?? since,
    notes_touched: noteIds.length,
    debriefs: (entries ?? []).map((e) => ({
      entry_id: e.id, kind: e.kind, day: e.entry_day, summary: e.summary, transcript: e.transcript,
      ledger: ((e.extraction?.applied_ops ?? []) as Op[]).filter((o) => o.op !== "create_note" && o.op !== "append_to_note")
        .map((o) => `${o.op}: ${o.title || o.text || ""}`.slice(0, 200)),
      notes: (events ?? []).filter((x) => x.entry_id === e.id).map((x) => (x.meta as { note_id?: string } | null)?.note_id)
        .map((id) => (notes ?? []).find((n) => n.id === id)).filter(Boolean)
        .map((n) => ({ note_id: n!.id, title: n!.title || ((n!.note_meta as unknown as { title?: string } | null)?.title ?? ""), body: n!.body })),
    })),
  };
}
export type DebriefPull = Awaited<ReturnType<typeof pullDebriefs>>;

export const DebriefPlan = z.strictObject({
  until: z.iso.datetime({ offset: true }),                     // the pull's `until`: the newest debrief read
  create: z.array(z.strictObject({ title: z.string().trim().min(1).max(120), body: z.string().trim().min(40), entry_id: z.uuid() })).max(10),
  append: z.array(z.strictObject({ note_id: z.uuid(), text: z.string().trim().min(20), entry_id: z.uuid() })).max(10),
});
export type DebriefPlan = z.infer<typeof DebriefPlan>;

/**
 * New notes land in New (the librarian files them), additions go at the end of a note; words already in a note never
 * change and every change keeps the old text in History. `write: false` only describes it. Moves the "read up to" mark.
 */
export async function applyDebriefNotes(db: SupabaseClient, userId: string, plan: DebriefPlan, write: boolean) {
  const targets = plan.append.length
    ? (await db.from("notes").select("id, title, body").eq("user_id", userId).is("trashed_at", null).in("id", plan.append.map((a) => a.note_id))).data ?? []
    : [];
  for (const a of plan.append) if (!targets.some((n) => n.id === a.note_id)) throw new Error(`No note ${a.note_id} to add to`);
  const lines = [
    ...plan.create.map((c) => `New note: ${c.title} (${c.body.length} characters)`),
    ...plan.append.map((a) => `Add to "${targets.find((n) => n.id === a.note_id)!.title || a.note_id}": ${a.text.length} characters`),
  ];
  if (!write) return lines;

  if (plan.create.length) {
    const { error } = await db.from("notes").insert(plan.create.map((c) => ({ id: randomUUID(), user_id: userId, title: c.title, body: c.body })));
    if (error) throw error;
  }
  for (const a of plan.append) {
    const note = targets.find((n) => n.id === a.note_id)!;
    const { error } = await db.from("notes").update({ body: `${note.body.trimEnd()}\n\n${a.text}`, updated_at: new Date().toISOString() })
      .eq("id", a.note_id).eq("user_id", userId);
    if (error) throw error;
  }
  const { error } = await db.from("settings").update({ debrief_notes_until: plan.until }).eq("user_id", userId);
  if (error) throw error;
  return lines;
}
