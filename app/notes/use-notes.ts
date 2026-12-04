"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/client";
import { blankNote, expired, fromRow, isEmpty, merge, type Note } from "@/lib/notes/model";
import {
  audioIds, cacheNote, cacheNotes, cachedNotes, dropNote, flushOutbox, getAudio, putAudio, putNote, removeAudio, waitingIds,
} from "@/lib/notes/store";

const byId = (notes: Note[], id: string) => notes.find((n) => n.id === id);
const onlineNow = () => navigator.onLine;
function subscribeOnline(cb: () => void) {
  addEventListener("online", cb);
  addEventListener("offline", cb);
  return () => {
    removeEventListener("online", cb);
    removeEventListener("offline", cb);
  };
}

// The last copy in this tab, so Hive shows the notes the moment it's tapped (each visit waited on IndexedDB and
// showed "Notes you add appear here" meanwhile; his note, 2 Nov). Only ever set in the browser.
let memo: Note[] | null = null;
let memoLoaded = false;                                            // the server has answered once in this tab
/** Called when the app opens (components/app-boot.tsx): the phone's copy is in memory before Hive is tapped. */
export async function preloadNotes() {
  if (memo) return;
  const cached = await cachedNotes().catch(() => []);
  if (!memo && cached.length) memo = cached;
}

/**
 * Every note, from the phone's copy first and then the server's. Each change is saved on the phone and sent
 * through the outbox; Realtime brings other devices' changes, and the newer write wins. Voice recordings wait
 * on the phone until transcribed, then are deleted.
 */
export function useNotes() {
  const [notes, setNotes] = useState<Note[]>(() => memo ?? []);
  const [loaded, setLoaded] = useState(() => memoLoaded);
  const [waiting, setWaiting] = useState(0);                       // changes not on the server yet
  const [onDevice, setOnDevice] = useState<Set<string>>(new Set());  // recordings on this phone, for Retry
  const [message, setMessage] = useState<string | null>(null);
  const online = useSyncExternalStore(subscribeOnline, onlineNow, () => true);

  // One copy the async code can read; every change goes through apply().
  const ref = useRef<Note[]>(memo ?? []);
  const apply = useCallback((fn: (prev: Note[]) => Note[]) => {
    ref.current = memo = fn(ref.current);
    setNotes(ref.current);
    return ref.current;
  }, []);

  const sync = useCallback(async () => {
    await flushOutbox();
    setWaiting((await waitingIds()).size);
  }, []);

  const save = useCallback((note: Note) => {
    const n = { ...note, updated_at: new Date().toISOString() };
    apply((prev) => (prev.some((x) => x.id === n.id) ? prev.map((x) => (x.id === n.id ? n : x)) : [n, ...prev]));
    void putNote(n).then(sync).catch((e) => setMessage(`That change didn't save on this phone. ${e instanceof Error ? e.message : ""}`));
    return n;
  }, [apply, sync]);

  const remove = useCallback((id: string) => {
    apply((prev) => prev.filter((n) => n.id !== id));
    void dropNote(id).then(sync).catch(() => {});
    void removeAudio(id).catch(() => {});
  }, [apply, sync]);

  // ---- voice notes: recordings wait in IndexedDB until /api/transcribe (with cleanup) gives the text ----
  const transcribing = useRef(false);
  const transcribeWaiting = useCallback(async () => {
    if (transcribing.current) return;
    transcribing.current = true;
    try {
      for (const id of await audioIds()) {
        const n = byId(ref.current, id);
        if (!n || n.trashed_at) { await removeAudio(id); continue; }    // the note was deleted
        if (!navigator.onLine) { if (n.status !== "queued") save({ ...n, status: "queued" }); continue; }
        save({ ...n, status: "transcribing", error: null });
        try {
          const audio = await getAudio(id);
          if (!audio) continue;
          const res = await fetch("/api/transcribe?cleanup=1", { method: "POST", headers: { "content-type": audio.mime }, body: audio.blob });
          const json = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(json.error ?? `The server answered ${res.status}`);
          const text: string = json.text || json.raw || "";        // text is "" when cleanup found only filler
          const latest = byId(ref.current, id) ?? n;
          if (!text && isEmpty(latest)) {
            remove(id);
            setMessage("No speech was picked up, so that voice note was removed.");
          } else {
            save({
              ...latest, body: latest.body && text ? `${latest.body}\n${text}` : latest.body || text, voice_text: text || null,
              status: null, error: null, models: { ...latest.models, ...json.models },
            });
          }
          await removeAudio(id);                                      // deleted once transcribed
        } catch (e) {
          const latest = byId(ref.current, id) ?? n;
          save(navigator.onLine
            ? { ...latest, status: "failed", error: e instanceof Error ? e.message : String(e) }
            : { ...latest, status: "queued" });
        }
      }
    } finally {
      setOnDevice(new Set(await audioIds().catch(() => [])));
      transcribing.current = false;
    }
  }, [save, remove]);

  // Load: the phone's copy at once, then the server's (bump `version` to reload; a stale load is ignored).
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    let current = true;
    (async () => {
      if (!ref.current.length) {
        const cached = await cachedNotes().catch(() => []);
        if (current && !ref.current.length && cached.length) apply(() => cached);
      }
      await sync();
      const { data, error } = await createClient().from("notes").select("*");
      if (!current) return;
      if (!error) {
        const waitingNow = await waitingIds();
        if (!current) return;
        const merged = apply((prev) => merge(prev, (data as Note[]).map(fromRow), waitingNow));
        void cacheNotes(merged).catch(() => {});
        for (const n of expired(merged, new Date())) remove(n.id);    // emptied after TRASH_DAYS in the Trash
      }
      memoLoaded ||= !error;
      setLoaded(true);
      void transcribeWaiting();
    })().catch((e) => {
      if (current) setMessage(`Couldn't load your notes. ${e instanceof Error ? e.message : ""}`);
      setLoaded(true);
    });
    return () => { current = false; };
  }, [version, apply, sync, remove, transcribeWaiting]);

  // Live: another device's change replaces ours only if it's newer.
  useEffect(() => {
    const supabase = createClient();
    let channel: RealtimeChannel | null = null;
    let live = true;
    // The browser client doesn't hand its sign-in to Realtime by itself; without it RLS hides every change ("401").
    void supabase.auth.getSession().then(async ({ data }) => {
      if (!live || !data.session) return;
      await supabase.realtime.setAuth(data.session.access_token);
      // Only this person's rows: without the filter Supabase checks every save against everyone online. A filter drops
      // DELETE events (they carry only the id); a note removed for good elsewhere goes at the next reload below.
      channel = supabase
        .channel("notes")
        .on("postgres_changes", { event: "*", schema: "public", table: "notes", filter: `user_id=eq.${data.session.user.id}` }, (p) => {
          if (p.errors?.length) return reload();                     // heard a change but can't read it: fetch instead
          // Most of what arrives is this device's own save coming back: nothing changes, nothing is stored again
          // (storing every note on every echo was a cost on each keystroke, 2026-10-20).
          if (p.eventType === "DELETE") {
            const id = (p.old as { id: string }).id;
            apply((prev) => prev.filter((n) => n.id !== id));
            void cacheNote(id, null).catch(() => {});
            return;
          }
          const row = fromRow(p.new as Note);
          const mine = ref.current.find((n) => n.id === row.id);
          if (mine && row.updated_at <= mine.updated_at) return;
          apply((prev) => (mine ? prev.map((n) => (n.id === row.id ? row : n)) : [row, ...prev]));
          void cacheNote(row.id, row).catch(() => {});
        })
        .subscribe();
    });
    return () => {
      live = false;
      if (channel) void supabase.removeChannel(channel);
    };
  }, [apply, reload]);

  // Back online or back in the app: send what waited, transcribe what waited, catch up on missed changes.
  useEffect(() => {
    const onOnline = () => { void sync(); void transcribeWaiting(); reload(); };
    const onVisible = () => document.visibilityState === "visible" && reload();
    addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [sync, transcribeWaiting, reload]);

  /** A finished recording: an empty voice note appears at once and fills in when the text comes back. */
  const addRecording = async (blob: Blob, fields: Partial<Note>) => {
    if (blob.size < 2000) return setMessage("Nothing was recorded.");
    const id = crypto.randomUUID();
    await putAudio({ id, blob, mime: blob.type.split(";")[0] || "audio/webm" });
    const now = new Date().toISOString();
    save(blankNote(id, now, { ...fields, voice: true, status: navigator.onLine ? "transcribing" : "queued" }));
    setOnDevice((s) => new Set(s).add(id));
    void transcribeWaiting();
  };

  /** The first fix to a fresh transcript teaches the voice profile (spellings for every mic). */
  const learnFrom = useCallback(async (id: string) => {
    const n = byId(ref.current, id);                                 // the latest copy: the editor may have just changed it
    if (!n?.voice_text || n.body === n.voice_text || !navigator.onLine) return;
    save({ ...n, voice_text: null });
    try {
      const res = await fetch("/api/notes/learn", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ before: n.voice_text, after: n.body }),
      });
      const json = await res.json();
      if (!res.ok) return;
      const latest = byId(ref.current, id);
      if (latest && json.usage) save({ ...latest, models: { ...latest.models, learn: { ...json.usage, fixes: json.fixes } } });
      if (json.fixes?.length) setMessage(`Learned: ${json.fixes.map((f: string) => f.split(" => ")[1]).join(", ")}`);
    } catch { /* learning is best-effort */ }
  }, [save]);

  /** Puts a version's text back on the server (the current text becomes a version), then here. */
  const restoreVersion = async (versionId: string) => {
    const { data, error } = await createClient().rpc("restore_note_version", { p_version: versionId });
    if (error || !data) {
      setMessage(`That version wasn't restored. ${error?.message ?? ""}`);
      return false;
    }
    const row = fromRow(data as Note);
    apply((prev) => prev.map((n) => (n.id === row.id ? row : n)));
    void cacheNotes(ref.current).catch(() => {});
    return true;
  };

  return {
    notes, loaded, online, waiting, onDevice, message, setMessage, save, remove, addRecording, learnFrom, restoreVersion,
    /** The newest copy of a note, ahead of what React last rendered. */
    latest: (id: string) => byId(ref.current, id),
    retry: () => void transcribeWaiting(),
  };
}
