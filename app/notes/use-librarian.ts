"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import type { Plan } from "@/lib/notes/librarian";
import type { Merge } from "@/lib/notes/merges";
import type { NoteMeta, Topic } from "@/lib/notes/model";

export type Run = {
  id: string; ran_at: string; undone_at: string | null; plan: Plan;
  report: { counts: Record<string, number>; connections: { a: string; b: string; why: string | null }[] };
};
/** A change the librarian won't make without his yes (librarian_asks; tools/asks.ts). */
export type Ask = { id: string; area: "notes" | "projects"; question: string; why: string | null };
type Saved = { meta: [string, NoteMeta][]; topics: Topic[]; run: Run | null; asks?: Ask[]; sortDay?: number; merges?: Merge[] };

const KEY = "sakshi-librarian-v2";
const readCache = (): Saved | null => {
  try { return JSON.parse(localStorage.getItem(KEY) ?? "null"); } catch { return null; }
};
const writeCache = (s: Saved) => {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* no storage: it just isn't cached */ }
};
// The last copy in this tab, so Hive opens with its topics at once (each visit read localStorage a frame late).
// Only ever set in the browser, so a cold open at /notes hydrates like the server's empty render.
let memo: Saved | null = null;
/** Called when the app opens (components/app-boot.tsx), before Hive is ever tapped. */
export function preloadLibrarian() {
  memo ??= readCache();
}

/**
 * What the librarian (/note-lib) worked out: topics and threads with summaries, its titles and links, the last
 * tidy, and the questions it waits on. Read-only, except Change topic, Undo and his answers (all need a connection).
 * Kept in localStorage for offline.
 */
export function useLibrarian() {
  const [saved, setSaved] = useState<Saved>(() => memo ?? { meta: [], topics: [], run: null });
  useEffect(() => { if (saved.topics.length || saved.meta.length) memo = saved; }, [saved]);
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let current = true;
    void (async () => {
      if (!memo) {
        const cached = await Promise.resolve().then(readCache);
        if (current && cached) setSaved(cached);
      }
      const db = createClient();
      const [meta, topics, run, asks, settings, merges] = await Promise.all([
        db.from("note_meta").select("note_id, topic_id, topic_by, title, related, seen_at"),
        db.from("note_topics").select("id, kind, name, summary, sources, summary_at, archived, updated_at, parent_id").order("name"),
        db.from("librarian_runs").select("id, ran_at, undone_at, plan, report").order("ran_at", { ascending: false }).limit(1),
        db.from("librarian_asks").select("id, area, question, why").is("answer", null).order("created_at"),
        db.from("settings").select("sort_day").maybeSingle(),
        // The librarian's merges of the last two weeks not answered yet (the Wednesday card picks the week).
        db.from("note_merges").select("id, into_title, from_title, merged_at, answer").is("answer", null)
          .gte("merged_at", new Date(Date.now() - 15 * 86_400_000).toISOString()).order("merged_at"),
      ]);
      if (!current || meta.error || topics.error || run.error) return;   // offline: the cached copy stays
      const next: Saved = {
        meta: meta.data.map((m) => [m.note_id, { topic_id: m.topic_id, topic_by: m.topic_by, title: m.title, related: m.related, seen_at: m.seen_at }]),
        topics: topics.data as Topic[],
        run: (run.data[0] as Run | undefined) ?? null,
        asks: (asks.data ?? []) as Ask[],                         // a table this build doesn't know yet: no questions
        sortDay: settings.data?.sort_day ?? 0,
        merges: (merges.data ?? []) as Merge[],                   // a table this build doesn't know yet: none
      };
      setSaved(next);
      setLoadedAt(new Date());
      writeCache(next);
    })().catch(() => { /* offline: the cached copy stays */ });
    return () => { current = false; };
  }, [version]);

  // Back online or back in the app: a tidy may have run on the laptop meanwhile.
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && reload();
    addEventListener("online", reload);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      removeEventListener("online", reload);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [reload]);

  /** Takes the last tidy back (undo_librarian_run). Returns why it didn't go through, or null. */
  const undo = async () => {
    if (!saved.run) return null;
    const { error } = await createClient().rpc("undo_librarian_run", { p_run: saved.run.id });
    reload();
    return error?.message ?? null;
  };

  /** His own topic for a note (the librarian then leaves it alone); null hands it back to the librarian. */
  const changeTopic = async (noteId: string, topicId: string | null) => {
    const { error } = await createClient().rpc("set_note_topic", { p_note: noteId, p_topic: topicId });
    reload();
    return error?.message ?? null;
  };

  /** His answers: gone from the card at once; the next librarian run applies the yes ones. Returns why not, or null. */
  const answer = async (ids: string[], said: "yes" | "no") => {
    setSaved((s) => ({ ...s, asks: (s.asks ?? []).filter((a) => !ids.includes(a.id)) }));
    const { error } = await createClient().from("librarian_asks").update({ answer: said, answered_at: new Date().toISOString() }).in("id", ids);
    if (error) reload();
    return error?.message ?? null;
  };

  /** Keep or Undo one of the librarian's merges (review_note_merge). Gone from the card at once; returns why not, or null. */
  const reviewMerge = async (id: string, said: "keep" | "undo") => {
    setSaved((s) => ({ ...s, merges: (s.merges ?? []).filter((m) => m.id !== id) }));
    const { error } = await createClient().rpc("review_note_merge", { p_merge: id, p_answer: said });
    if (error) reload();
    return error?.message ?? null;
  };

  return {
    meta: new Map(saved.meta), topics: saved.topics, run: saved.run, asks: saved.asks ?? [], sortDay: saved.sortDay ?? 0,
    merges: saved.merges ?? [], loadedAt, undo, changeTopic, answer, reviewMerge,
  };
}
