// Notes on the phone (IndexedDB), so Notes opens and edits in airplane mode:
//   notes  - the last known copy of every note (the screen starts from it)
//   outbox - whole notes waiting to be sent (null = delete for good); the newest copy of a note replaces older ones
//   audio  - voice recordings waiting for transcription; deleted once transcribed
// Its own database, so Sakshi's capture store (lib/capture/store.ts) is never upgraded under a recording.
import { createClient } from "@/lib/supabase/client";
import type { Note } from "./model";
import { isDeviceUser } from "@/lib/device-user";

type Outgoing = { id: string; note: Note | null };
type Audio = { id: string; blob: Blob; mime: string };
type Store = "notes" | "outbox" | "audio";

let dbPromise: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open("sakshi-notes", 1);
    req.onupgradeneeded = () => {
      for (const name of ["notes", "outbox", "audio"]) req.result.createObjectStore(name, { keyPath: "id" });
    };
    req.onsuccess = () => {
      // Sign-out deletes this database (lib/device.ts): let go of it at once instead of blocking the delete.
      req.result.onversionchange = () => { req.result.close(); dbPromise = null; };
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

const done = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
const committed = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });

async function all<T>(name: Store): Promise<T[]> {
  return done((await db()).transaction(name).objectStore(name).getAll() as IDBRequest<T[]>);
}

export const cachedNotes = () => all<Note>("notes");

/** Replace the stored copy with what the screen now holds. */
export async function cacheNotes(notes: Note[]) {
  const tx = (await db()).transaction("notes", "readwrite");
  const s = tx.objectStore("notes");
  s.clear();
  for (const n of notes) s.put(n);
  await committed(tx);
}

/** One note's stored copy: the newer one heard from another device (null: deleted there). */
export async function cacheNote(id: string, note: Note | null) {
  const tx = (await db()).transaction("notes", "readwrite");
  if (note) tx.objectStore("notes").put(note);
  else tx.objectStore("notes").delete(id);
  await committed(tx);
}

/** Save a note on the phone and queue it for the server, in one step. */
export async function putNote(note: Note) {
  const tx = (await db()).transaction(["notes", "outbox"], "readwrite");
  tx.objectStore("notes").put(note);
  tx.objectStore("outbox").put({ id: note.id, note } satisfies Outgoing);
  await committed(tx);
}

/** Delete a note for good, here now and on the server when online. */
export async function dropNote(id: string) {
  const tx = (await db()).transaction(["notes", "outbox"], "readwrite");
  tx.objectStore("notes").delete(id);
  tx.objectStore("outbox").put({ id, note: null } satisfies Outgoing);
  await committed(tx);
}

export const waitingIds = async () => new Set((await all<Outgoing>("outbox")).map((o) => o.id));

async function sendOnce(): Promise<boolean> {
  try {
    const out = await all<Outgoing>("outbox");
    if (!out.length) return true;
    if (!navigator.onLine) return false;
    const supabase = createClient();
    const session = (await supabase.auth.getSession()).data.session;
    if (!session || !isDeviceUser(session.user.id)) return false;
    const saves = out.flatMap((o) => (o.note ? [o.note] : []));
    const deletes = out.filter((o) => !o.note).map((o) => o.id);
    if (saves.length) {
      const { error } = await supabase.rpc("save_notes", { p_notes: saves });
      if (error) throw error;
    }
    if (deletes.length) {
      const { error } = await supabase.from("notes").delete().in("id", deletes);
      if (error) throw error;
    }
    const tx = (await db()).transaction("outbox", "readwrite");
    const box = tx.objectStore("outbox");
    for (const o of out) {
      box.get(o.id).onsuccess = (e) => {
        const now = (e.target as IDBRequest<Outgoing | undefined>).result;
        if (now && (now.note?.updated_at ?? null) === (o.note?.updated_at ?? null)) box.delete(o.id);
      };
    }
    await committed(tx);
    return (await all<Outgoing>("outbox")).length === 0;
  } catch (e) {
    console.warn("notes sync paused, will retry", e);
    return false;
  }
}

let flushing: Promise<boolean> | null = null;
let again = false;

/**
 * Send the outbox: saves through save_notes() (an older write never overwrites a newer one), deletes by id.
 * An entry is cleared only if it didn't change while it was being sent; a change made meanwhile triggers
 * one more round. True = nothing left to send. Runs on every change, on reconnect, and when the app opens
 * or comes back (components/app-boot.tsx).
 */
export function flushOutbox(): Promise<boolean> {
  if (flushing) {
    again = true;
    return flushing;
  }
  flushing = (async () => {
    let ok = false;
    try {
      do {
        again = false;
        ok = await sendOnce();
      } while (again);
    } finally {
      flushing = null;
    }
    return ok;
  })();
  return flushing;
}

export async function putAudio(a: Audio) {
  await done((await db()).transaction("audio", "readwrite").objectStore("audio").put(a));
}
export async function getAudio(id: string): Promise<Audio | undefined> {
  return done((await db()).transaction("audio").objectStore("audio").get(id) as IDBRequest<Audio | undefined>);
}
export async function audioIds(): Promise<string[]> {
  return (await done((await db()).transaction("audio").objectStore("audio").getAllKeys())).map(String);
}
export async function removeAudio(id: string) {
  await done((await db()).transaction("audio", "readwrite").objectStore("audio").delete(id));
}
