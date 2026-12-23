// The server half of capture: claim the entry, transcribe its audio (Gemini), extract proposed ops and answer
// any questions, and leave it at needs_review (or answered, when it only asked). Any failure marks it failed
// with the reason; the audio is never touched.
import type { SupabaseClient } from "@supabase/supabase-js";
import { transcribe } from "@/lib/ai/gemini";
import { answer, onlyAsked, type Reply } from "@/lib/answer/answer";
import { loadAnswerData } from "@/lib/answer/load";
import { matchSameWork } from "@/lib/extraction/dedupe";
import { extract } from "@/lib/extraction/extract";
import { answerRounds, noteDigest, type DaySoFar, type EntryKind, type ExtractionContext } from "@/lib/extraction/context";
import { loadOrder, orderContext, sayTonight } from "@/lib/extraction/order";
import { composeNotes } from "@/lib/notes/compose";
import { embeddedMeta, ownOrLibrarianTitle } from "@/lib/notes/librarian";
import { kept, Told } from "@/lib/oops";
import { reviewText, type ReviewContent } from "@/lib/review/build";
import { asUser } from "@/lib/request-user";
import { createAdminClient } from "@/lib/supabase/admin";
import { addDays, dayStart, localDay } from "@/lib/time";

type Entry = {
  id: string; user_id: string; kind: EntryKind; status: string; audio_path: string | null; audio_mime: string | null;
  transcript: string | null; created_at: string; models: Record<string, unknown> | null;
  prompt_versions: Record<string, unknown> | null; review_id: string | null;
};

/** Everything the model may refer to, scoped to one user (service role, so filter explicitly). */
export async function loadContext(db: SupabaseClient, userId: string, kind: EntryKind, now: Date, reviewId: string | null = null) {
  const [projects, items, notes, recent, settings, review, loaded] = await Promise.all([
    db.from("projects").select("id, name, aliases, description").eq("user_id", userId).eq("status", "active").order("name"),
    db.from("items").select("id, title, project_id, due_date, kind, committed_to, times_pushed")
      .eq("user_id", userId).eq("status", "open").order("last_touched_at", { ascending: false }).limit(150),
    db.from("notes").select("id, title, body, note_meta(title)").eq("user_id", userId).is("trashed_at", null).eq("archived", false)
      .order("updated_at", { ascending: false }).limit(200),
    db.from("entries").select("entry_day, summary").eq("user_id", userId).eq("status", "applied")
      .order("applied_at", { ascending: false }).limit(3),
    db.from("settings").select("vocabulary, brief").eq("user_id", userId).maybeSingle(),
    reviewId ? db.from("reviews").select("period, period_start, period_end, content").eq("user_id", userId).eq("id", reviewId).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    loadOrder(db, userId, now),
  ]);
  for (const r of [projects, items, notes, recent, settings, review]) if (r.error) throw r.error;

  const names = new Map((projects.data ?? []).map((p) => [p.id as string, p.name as string]));
  const order = loaded ? orderContext(loaded, names.get(loaded.goal.project_id!), now) : undefined;
  const ctx: ExtractionContext = {
    now, kind,
    projects: (projects.data ?? []).map((p) => ({ id: p.id, name: p.name, aliases: p.aliases ?? [], description: p.description })),
    openItems: (items.data ?? []).filter((i) => !order || i.id !== loaded?.goal.id).map((i) => ({   // the order's own row isn't a task to act on
      id: i.id, title: i.title, project: names.get(i.project_id) ?? "", due: i.due_date ?? "",
      kind: i.kind, committed_to: i.committed_to ?? "", times_pushed: i.times_pushed,
    })),
    notes: (notes.data ?? []).map((n) => noteDigest({ ...n, title: ownOrLibrarianTitle(n, embeddedMeta(n.note_meta)) }))
      .filter((n) => n !== null),
    recentSummaries: (recent.data ?? []).filter((e) => e.summary).map((e) => ({ day: e.entry_day, summary: e.summary })),
    brief: settings.data?.brief ?? "",
    ...(review.data && {
      review: reviewText(review.data.content as ReviewContent, `The ${review.data.period} ${review.data.period_start} to ${review.data.period_end}`),
    }),
    ...(order && { order }),
  };
  ctx.day = await loadDay(db, userId, now, names);
  const vocabulary = [...ctx.projects.flatMap((p) => [p.name, ...p.aliases]), ...(settings.data?.vocabulary ?? [])];
  return { ctx, vocabulary };
}

/**
 * What he recorded since the last debrief (at most 3 days back; the start of today when there was none): sessions with
 * his words or what the PC saw, tasks ticked outside debriefs, notes made or edited. So he never says a thing twice.
 */
export async function loadDay(db: SupabaseClient, userId: string, now: Date, projectName: Map<string, string>): Promise<DaySoFar> {
  const last = await db.from("entries").select("created_at").eq("user_id", userId).neq("kind", "quick")
    .in("status", ["applied", "answered", "needs_review"]).lt("created_at", now.toISOString())
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (last.error) throw last.error;
  const floor = dayStart(addDays(localDay(now), -3));
  const lastAt = last.data ? new Date(last.data.created_at) : null;
  const since = (lastAt ? (lastAt > floor ? lastAt : floor) : dayStart(localDay(now))).toISOString();
  const [sessions, ticked, notes] = await Promise.all([
    db.from("time_sessions").select("started_at, ended_at, title, summary, description, project_id, auto")
      .eq("user_id", userId).gt("ended_at", since).lte("started_at", now.toISOString()).order("started_at").limit(60),
    db.from("events").select("text").eq("user_id", userId).eq("type", "done").neq("source", "debrief")
      .gt("created_at", since).lte("created_at", now.toISOString()).order("created_at").limit(40),
    db.from("notes").select("id, title, body, created_at, note_meta(title)").eq("user_id", userId).is("trashed_at", null)
      .gt("updated_at", since).lte("created_at", now.toISOString()).order("updated_at", { ascending: false }).limit(20),
  ]);
  for (const r of [sessions, ticked, notes]) if (r.error) throw r.error;
  return {
    since,
    sessions: (sessions.data ?? [])
      .map((s) => ({
        start: s.started_at, minutes: Math.round((Date.parse(s.ended_at!) - Date.parse(s.started_at)) / 60000),
        project: (s.project_id && projectName.get(s.project_id)) || "", by: (s.auto ? "pc" : "you") as "pc" | "you",
        title: [s.title, s.auto ? s.summary : null].filter(Boolean).join(": ").slice(0, 300),
        words: (s.description ?? "").trim().slice(0, 600),
      }))
      .filter((s) => s.minutes >= 3 && (s.title || s.words)),
    ticked: (ticked.data ?? []).map((e) => e.text),
    notes: (notes.data ?? []).map((n) => ({
      id: n.id, title: ownOrLibrarianTitle(n, embeddedMeta(n.note_meta)) || "(untitled)", made: Date.parse(n.created_at) > Date.parse(since),
    })),
  };
}

/**
 * Auto-apply (Settings, off by default; BUILD_PLAN "Trust before automation"): only when he switched it on, there is
 * something to apply, every card is high confidence and the model has no question for him.
 */
export async function autoApplies(db: SupabaseClient, userId: string, x: { ops: { confidence: string }[]; questions: string[] }) {
  if (!x.ops.length || x.questions.length || !x.ops.every((o) => o.confidence === "high")) return false;
  const { data } = await db.from("settings").select("auto_apply_high_confidence").eq("user_id", userId).maybeSingle();
  return Boolean(data?.auto_apply_high_confidence);
}

/** A recording's path is the person's to write (entries is their table); the server reads and deletes only inside their own folder. */
export const ownAudio = (userId: string, path: string | null | undefined): path is string => Boolean(path?.startsWith(`${userId}/`) && !path.includes(".."));

/** Transcribes, reads and answers an entry, as its owner (their zone, AI consent and caps) whoever called. */
export async function processEntry(entryId: string): Promise<void> {
  const { data, error } = await createAdminClient().from("entries").select("user_id").eq("id", entryId).maybeSingle();
  if (error) throw error;
  if (data) await asUser(data.user_id, () => processAsOwner(entryId));
}

async function processAsOwner(entryId: string): Promise<void> {
  const db = createAdminClient();
  const claimed = await db.rpc("claim_entry", { p_entry_id: entryId });
  if (claimed.error) throw claimed.error;
  const entry = (claimed.data as Entry[] | null)?.[0];
  if (!entry) return;                                   // already running, applied, or gone

  const models = { ...(entry.models ?? {}) };
  const prompt_versions = { ...(entry.prompt_versions ?? {}) };
  const save = async (patch: Record<string, unknown>) => {
    const { error } = await db.from("entries").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", entryId);
    if (error) throw error;
  };

  try {
    const { ctx, vocabulary } = await loadContext(db, entry.user_id, entry.kind, new Date(entry.created_at), entry.review_id);
    let transcript = entry.transcript ?? "";

    if (entry.status === "transcribing") {
      if (!entry.audio_path) throw new Told("No audio and no transcript on this entry");
      if (!ownAudio(entry.user_id, entry.audio_path)) throw new Told("This recording isn't where Saxi keeps recordings. Record it again.");
      const file = await db.storage.from("audio").download(entry.audio_path);
      if (file.error) throw file.error;
      const stt = await transcribe(Buffer.from(await file.data.arrayBuffer()), entry.audio_mime ?? "audio/webm", vocabulary);
      if (!stt.text) throw new Told("No speech found in this recording. Archive it, or retry if you did say something.");
      transcript = stt.text;
      models.stt = stt.usage;
      prompt_versions.stt = `${stt.usage.model} verbatim`;
      await save({ transcript, status: "extracting", models, prompt_versions });
    }

    // The answer runs beside extraction and never fails the entry; a recording with no questions gets "".
    const [extracted, asked] = await Promise.allSettled([
      extract(ctx, transcript),
      loadAnswerData(db, entry.user_id, ctx.now).then((data) => answer(data, transcript)),
    ]);
    if (extracted.status === "rejected") throw extracted.reason;
    const r = extracted.value;
    models.extract = r.usage;
    prompt_versions.extract = r.promptId;
    if (r.projectMatch) {
      models.project_match = r.projectMatch.usage ?? { error: r.projectMatch.error };
      prompt_versions.project_match = "match-project.v2";
    }
    let reply: Reply | { error: string };
    if (asked.status === "fulfilled") {
      reply = asked.value.reply;
      models.answer = asked.value.usage;
      prompt_versions.answer = asked.value.promptId;
    } else {
      reply = { error: String(asked.reason instanceof Error ? asked.reason.message : asked.reason).slice(0, 500) };
      models.answer = reply;
    }
    // Work named again in the order's project is its old task, not a copy. Asked beside the notes, so nobody waits for both.
    const asking = matchSameWork(db, entry.user_id, ctx, r.extraction.ops, transcript);
    // Notes the extractor made or added to are written again from the transcript, so a long ramble keeps its substance.
    if (r.extraction.ops.some((o) => o.op === "create_note" || o.op === "append_to_note")) {
      const bodyOf = async (id: string) => (await db.from("notes").select("body").eq("id", id).eq("user_id", entry.user_id).maybeSingle()).data?.body ?? null;
      const composed = await composeNotes(r.extraction.ops, transcript, r.extraction.entry_day, bodyOf);
      r.extraction.ops = composed.ops;
      models.compose = composed.runs;
      prompt_versions.compose = composed.promptId;
    }
    const same = await asking;
    r.extraction.ops = r.extraction.ops.flatMap((o) => same.becomes.get(o) ?? [o]);
    r.dropped.push(...same.dropped);
    if (same.usage || same.error) {
      models.same_work = same.usage ?? { error: same.error };
      prompt_versions.same_work = "same-work.v1";
    }
    // Last, after whatever changed the cards above.
    r.extraction = sayTonight(r.extraction, ctx, transcript, "answer" in reply && reply.only_questions);
    if (answerRounds(transcript) >= 2) r.extraction.questions = [];        // two rounds of questions at most (A4)
    const status = onlyAsked("answer" in reply ? reply : undefined, r.extraction.ops.length) ? "answered" : "needs_review";
    await save({
      status,
      entry_day: r.extraction.entry_day,
      summary: r.extraction.summary,
      energy: r.extraction.energy || null,
      extraction: { ...r.extraction, dropped: r.dropped, fallback_from: r.fallbackFrom ?? null, reply },
      models,
      prompt_versions,
    });
    if (status === "needs_review" && (await autoApplies(db, entry.user_id, r.extraction))) {
      // The same one-transaction apply as the review screen's button; if it doesn't go through, the cards wait for him.
      const applied = await db.rpc("apply_extraction", { p_entry_id: entryId, p_ops: r.extraction.ops });
      if (applied.error) console.error(`entry ${entryId}: auto-apply didn't go through:`, applied.error.message);
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`entry ${entryId} didn't go through:`, message);
    await save({ status: "failed", error: kept(e, "That didn't go through. Retry it.").slice(0, 1000), models }).catch(() => {});
  }
}
