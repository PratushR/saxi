import { embeddedMeta, shownTitle } from "@/lib/notes/librarian";
import { createClient, getUserId } from "@/lib/supabase/server";
import { endingSoon } from "@/lib/trial";

/** Entry status for the review screen's 1-second poll, plus readable names for every referenced id. */
export async function GET(_request: Request, ctx: RouteContext<"/api/entries/[id]">) {
  const { id } = await ctx.params;
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });

  const { data: e } = await supabase
    .from("entries")
    .select("id, kind, source, status, error, transcript, summary, entry_day, extraction, audio_path, audio_seconds, created_at, applied_at")
    .eq("id", id)
    .maybeSingle();
  if (!e) return Response.json({ error: "Not found" }, { status: 404 });

  const ops: { item_id?: string; note_id?: string; project_id?: string }[] = e.extraction?.ops ?? [];
  const itemIds = [...new Set(ops.map((o) => o.item_id).filter(Boolean))] as string[];
  const noteIds = [...new Set(ops.map((o) => o.note_id).filter(Boolean))] as string[];
  const [items, notes, projects, audio, account] = await Promise.all([
    itemIds.length ? supabase.from("items").select("id, title, due_date").in("id", itemIds) : { data: [] },
    noteIds.length ? supabase.from("notes").select("id, title, body, note_meta(title)").in("id", noteIds) : { data: [] },
    supabase.from("projects").select("id, name"),
    e.audio_path ? supabase.storage.from("audio").createSignedUrl(e.audio_path, 3600) : null,
    supabase.from("accounts").select("trial_ends_at").maybeSingle(),
  ]);

  return Response.json({
    id: e.id, kind: e.kind, source: e.source, status: e.status, error: e.error, transcript: e.transcript,
    summary: e.summary, entry_day: e.entry_day, created_at: e.created_at, applied_at: e.applied_at,
    questions: e.extraction?.questions ?? [], ops, dropped: e.extraction?.dropped ?? [], reply: e.extraction?.reply ?? null,
    applied_ops: e.extraction?.applied_ops ?? null,
    items: Object.fromEntries((items.data ?? []).map((i) => [i.id, { title: i.title, due: i.due_date }])),
    // A note's name as its card shows it: his title, else the librarian's, else its first line.
    notes: Object.fromEntries((notes.data ?? []).map((n) => [n.id, shownTitle(n, embeddedMeta(n.note_meta)) || "a note"])),
    projects: Object.fromEntries((projects.data ?? []).map((p) => [p.id, p.name])),
    audio_url: audio?.data?.signedUrl ?? null,
    trial_ends: endingSoon(account.data?.trial_ends_at, new Date()),   // in the last 3 days: Saxi mentions it once a day
  });
}
