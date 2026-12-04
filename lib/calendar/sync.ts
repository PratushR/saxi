// The calendar feed, the server half: read the secret address, keep calendar_events in step from yesterday to 30
// days ahead, and put each meeting on the timeline once it has ended (event 'meeting', source 'calendar').
import { lookup } from "node:dns/promises";
import { BlockList, isIPv4, isIPv6 } from "node:net";
import type { SupabaseClient } from "@supabase/supabase-js";
import { wordMatch } from "@/lib/extraction/dedupe";
import { getIntegration, isDown, recordSync } from "@/lib/integrations";
import { kept, Told } from "@/lib/oops";
import { addDays, dayStart, localDay } from "@/lib/time";
import { ownerOf, parseIcs, TOO_BIG, type CalEvent } from "./ics";

const AHEAD_DAYS = 30;
const MAX_BYTES = 15_000_000;
const RETRY_MS = 60 * 60_000;                                 // a feed that is down is tried once an hour, not every tick

// Where a feed may live: the public internet. Checked on every hop, against what the name resolves to, so a name or a
// redirect can't point the server at itself or a private network (L4 check, 2026-11-14).
const PRIVATE = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) PRIVATE.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) PRIVATE.addSubnet(net, bits, "ipv6");

export function isPublicAddress(ip: string) {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];           // an IPv4 address written as IPv6
  if (v4 || isIPv4(ip)) return !PRIVATE.check(v4 ?? ip, "ipv4");
  return isIPv6(ip) && !PRIVATE.check(ip, "ipv6");
}

async function publicUrl(url: URL) {
  if (url.protocol !== "https:") throw new Told("The address has to start with https://");
  if (url.hostname === "localhost" || /^[\d.]+$|^\[|\.local$|\.internal$/.test(url.hostname)) throw new Told("That address isn't on the internet");
  const found = await lookup(url.hostname, { all: true }).catch(() => []);
  if (!found.length) throw new Told("That address can't be found");
  if (!found.every((a) => isPublicAddress(a.address))) throw new Told("That address isn't on the internet");
}

/** The body as text, read no further than MAX_BYTES: a feed (or one that arrives compressed) can't make the server hold more (W5). */
async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  for (let size = 0; ;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Told(TOO_BIG);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Reads a feed: https only, on the public internet at every redirect (3 at most), 20 s, under 15 MB, and it has to be
 * iCalendar. Throws with a reason he can act on.
 */
export async function fetchIcs(address: string): Promise<string> {
  let url: URL;
  try { url = new URL(address.trim().replace(/^webcal:/i, "https:")); } catch { throw new Told("That doesn't look like a web address"); }
  let res: Response | null = null;
  for (let hop = 0; hop < 4; hop++) {
    await publicUrl(url);
    res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(20_000), headers: { accept: "text/calendar" } });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!next) break;
    url = new URL(next, url);
    res = null;
  }
  if (!res) throw new Told("The address sends us round in circles");
  if (!res.ok) {
    throw new Told(res.status === 404 || res.status === 403
      ? "The calendar no longer answers at this address (it may have been reset). Copy the secret address again."
      : `The calendar answered ${res.status}`);
  }
  if (Number(res.headers.get("content-length")) > MAX_BYTES) throw new Told(TOO_BIG);
  const text = await readCapped(res);
  if (!text.trimStart().startsWith("BEGIN:VCALENDAR")) throw new Told("That address isn't a calendar feed (iCal)");
  return text;
}

/** The window a sync keeps: yesterday's 04:00 to 30 days ahead. */
export function syncWindow(now: Date) {
  const today = localDay(now);
  return { from: dayStart(addDays(today, -1)), to: dayStart(addDays(today, AHEAD_DAYS + 1)) };
}

/** Meetings that have ended, since yesterday's 04:00, as timeline events (all-day events aren't meetings). */
export function endedMeetings(events: CalEvent[], now: Date, projects: { id: string; name: string; aliases: string[] }[]) {
  const since = syncWindow(now).from.getTime();
  return events
    .filter((e) => !e.all_day && Date.parse(e.ends_at) <= now.getTime() && Date.parse(e.starts_at) >= since)
    .map((e) => ({
      occurred_on: localDay(new Date(e.starts_at)), occurred_at: e.starts_at, type: "meeting", text: e.title || "(No title)",
      project_id: wordMatch(e.title, projects)?.id ?? null, source: "calendar", external_ref: `cal:${e.id}`,
      meta: { start: e.starts_at, end: e.ends_at, ...(e.location && { location: e.location }) },
    }));
}

/** Stores one parsed feed: rows not seen in this sync (gone, or out of the window) are deleted. */
export async function storeCalendar(db: SupabaseClient, userId: string, address: string, ics: string, now = new Date()) {
  const { from, to } = syncWindow(now);
  const owner = ownerOf(address);
  const { name, events } = parseIcs(ics, from, to, owner ? [owner] : []);
  const stamp = now.toISOString();
  for (let i = 0; i < events.length; i += 500) {
    const { error } = await db.from("calendar_events").upsert(
      events.slice(i, i + 500).map((e) => ({ user_id: userId, ...e, updated_at: stamp })), { onConflict: "user_id,id" });
    if (error) throw error;
  }
  const gone = await db.from("calendar_events").delete().eq("user_id", userId).lt("updated_at", stamp);
  if (gone.error) throw gone.error;

  const { data: projects, error } = await db.from("projects").select("id, name, aliases").eq("user_id", userId).eq("status", "active");
  if (error) throw error;
  const meetings = endedMeetings(events, now, projects ?? []).map((m) => ({ ...m, user_id: userId }));
  if (meetings.length) {
    const logged = await db.from("events").upsert(meetings, { onConflict: "user_id,source,external_ref", ignoreDuplicates: true });
    if (logged.error) throw logged.error;
  }
  return { name: name || owner || "Calendar", events: events.length, meetings: meetings.length };
}

/** The tick's job: null when no calendar is connected; throws (and counts a failure) when the feed can't be read. */
export async function syncCalendar(db: SupabaseClient, userId: string, now = new Date()) {
  const feed = await getIntegration(db, userId, "calendar");
  if (!feed) return null;
  // Down (3 fails in a row): once an hour is enough, so a broken or hostile address can't take time from every tick (W5).
  // Connecting it again in Settings resets the count and reads it at once.
  if (isDown(feed) && now.getTime() - Date.parse(feed.updated_at) < RETRY_MS) return null;
  try {
    const address = feed.secret();
    const result = await storeCalendar(db, userId, address, await fetchIcs(address), now);
    await recordSync(db, userId, "calendar", { meta: { ...feed.meta, name: result.name, events: result.events } });
    return result;
  } catch (e) {
    await recordSync(db, userId, "calendar", { error: kept(e, "The calendar couldn't be read"), fails: feed.fails }).catch(() => {});
    throw e;
  }
}
