// This device's copies of one person's data (DEPLOY_PLAN §3.10): signing out wipes them, and so does a different
// person signing in on the same device. What hasn't been sent yet is tried once more and counted first, so nothing is
// deleted without a warning.
import { listPending } from "@/lib/capture/store";
import { flushPending } from "@/lib/capture/upload";
import { flushOutbox, waitingIds } from "@/lib/notes/store";
import { DEVICE_USER_KEY as USER_KEY } from "@/lib/device-user";
import { appPushOff, browserPush, inApp, pushAddress } from "@/lib/native";
import { createClient } from "@/lib/supabase/client";

const DATABASES = ["sakshi-notes", "sakshi"];                 // lib/notes/store.ts, lib/capture/store.ts

/** Recordings and notes still waiting to send, after one more try. */
export async function unsent(): Promise<number> {
  await Promise.allSettled([flushOutbox(), flushPending()]);
  const [notes, recordings] = await Promise.all([
    waitingIds().catch(() => new Set<string>()),
    listPending().catch(() => []),
  ]);
  return notes.size + recordings.length;
}

/** Deletes everything Saxi keeps on this device: storage, both databases, the page cache and the zone cookie. */
export async function wipeDevice() {
  // Reminders go with the person: left on, the next person here would get the last one's morning brief. The row goes in
  // signOut below; when someone else just signs in here, the push service answers 410 for it and lib/push.ts deletes it.
  try { await (await browserPush())?.unsubscribe(); } catch { /* no push here */ }
  // The iPhone app has no subscription to end: iOS is told to stop showing Saxi's reminders here. The row itself goes
  // in signOut below, or when the next person on this phone turns reminders on (/api/push).
  if (inApp()) await appPushOff();
  const listed = (await indexedDB.databases?.().catch(() => [])) ?? [];
  const names = new Set([...DATABASES, ...listed.map((d) => d.name ?? "")].filter(Boolean));
  await Promise.all([...names].map((name) => new Promise<void>((done) => {
    const r = indexedDB.deleteDatabase(name);
    r.onsuccess = r.onerror = r.onblocked = () => done();
  })));
  if ("caches" in self) await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
  // Storage last: it holds the record of whose device this is, and the unsent notes and recordings just deleted above
  // are only sent while that record matches. Cleared first, a send racing this wipe could put the last person's
  // unsent words into the next person's account (W5).
  for (const s of [localStorage, sessionStorage]) {
    try { s.clear(); } catch { /* storage blocked: nothing kept there */ }
  }
  document.cookie = "tz=; Max-Age=0; path=/";
}

export async function signOut(to = "/login") {
  // Before the session ends: after it, the row can't be deleted. /api/push hears that it's a sign-out, so Witness offers
  // reminders again after the next sign-in. Not waited on for long: the request goes on without this page (keepalive).
  const endpoint = await pushAddress();
  if (endpoint) await Promise.race([
    fetch("/api/push", { method: "DELETE", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint, signedOut: true }) }).catch(() => {}),
    new Promise((r) => setTimeout(r, 1500)),
  ]);
  await createClient().auth.signOut({ scope: "local" }).catch(() => {});
  await wipeDevice();
  location.replace(to);
}

/**
 * Called once a session is known: if someone else used this device last, wipe their copies and reload (true).
 * The first run after this shipped finds no record and keeps what's there: it's the same person's.
 */
export async function guardUser(userId: string): Promise<boolean> {
  let last: string | null;
  try { last = localStorage.getItem(USER_KEY); } catch { return false; }
  if (last === userId) return false;
  if (last) await wipeDevice();
  try { localStorage.setItem(USER_KEY, userId); } catch { /* storage blocked */ }
  if (!last) return false;
  location.reload();
  return true;
}
