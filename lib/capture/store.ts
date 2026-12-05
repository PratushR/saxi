// Phone-side storage (IndexedDB) so no capture is ever lost: recordings are saved in 5-second
// chunks while they happen, typed notes are saved before upload, and both wait here until online.

export type Pending = {
  id: string;                       // becomes entries.id
  kind: "debrief" | "quick" | "catch_up" | "plan";
  source: "voice" | "text";
  state: "recording" | "ready";
  createdAt: number;
  mime?: string;
  seconds?: number;
  text?: string;
};

const DB = "sakshi";
let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("pending", { keyPath: "id" });
      req.result.createObjectStore("chunks", { autoIncrement: true }).createIndex("byEntry", "entryId");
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

async function store(name: "pending" | "chunks", mode: IDBTransactionMode = "readonly") {
  return (await db()).transaction(name, mode).objectStore(name);
}

export async function putPending(p: Pending) {
  await done((await store("pending", "readwrite")).put(p));
}

export async function listPending(): Promise<Pending[]> {
  const all = await done((await store("pending")).getAll() as IDBRequest<Pending[]>);
  return all.sort((a, b) => a.createdAt - b.createdAt);
}

export async function addChunk(entryId: string, seq: number, blob: Blob) {
  await done((await store("chunks", "readwrite")).add({ entryId, seq, blob }));
}

export async function getAudio(entryId: string, mime: string): Promise<Blob> {
  const rows = await done(
    (await store("chunks")).index("byEntry").getAll(entryId) as IDBRequest<{ seq: number; blob: Blob }[]>,
  );
  return new Blob(rows.sort((a, b) => a.seq - b.seq).map((r) => r.blob), { type: mime });
}

/** Drops a capture's audio and keeps the capture (the iPhone app hands its recording over again: native-mic.ts). */
export async function clearChunks(id: string) {
  const chunks = await store("chunks", "readwrite");
  const keys = await done(chunks.index("byEntry").getAllKeys(id));
  await Promise.all(keys.map((k) => done(chunks.delete(k))));
}

/** Forget a capture once the server has it (or if it was empty). */
export async function removePending(id: string) {
  await done((await store("pending", "readwrite")).delete(id));
  await clearChunks(id);
}
