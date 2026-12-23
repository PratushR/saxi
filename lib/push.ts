// Web push to every phone or browser that turned reminders on (push_subscriptions). VAPID keys from env; the
// subject is the app's address, so no email goes to the push services. A subscription the push service says is
// gone (404/410: uninstalled, cleared, permission revoked) is deleted. The iPhone app's rows hold Apple's own address
// for that phone and go out through lib/apns.ts instead.
import type { SupabaseClient } from "@supabase/supabase-js";
import webpush, { type WebPushError } from "web-push";
import { isApnsEndpoint, sendApns } from "@/lib/apns";

/** `stay`: on a computer it stays on the screen until it's closed (public/sw.js). */
export type PushMessage = { title: string; body?: string; url: string; tag: string; stay?: boolean };

/**
 * The push services browsers hand out endpoints for (Chrome and Android, Firefox, Edge and Windows, Safari and iOS).
 * The endpoint is the person's to write, and the server calls it: anything else would turn Saxi into a way to send
 * requests to any address (W5).
 */
export function isPushEndpoint(endpoint: string) {
  let url: URL;
  try { url = new URL(endpoint); } catch { return false; }
  const h = url.hostname;
  return url.protocol === "https:" && !url.port && !url.username
    && (h === "fcm.googleapis.com" || h.endsWith(".push.services.mozilla.com") || h.endsWith(".notify.windows.com") || h.endsWith(".push.apple.com"));
}
const MAX_DEVICES = 20;
const SEND_MS = 10_000;                                       // a push service that doesn't answer must not hold the tick

let configured = false;
function configure() {
  if (configured) return;
  const [subject, pub, priv] = [process.env.VAPID_SUBJECT, process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY];
  if (!subject || !pub || !priv) throw new Error("VAPID_SUBJECT, NEXT_PUBLIC_VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be set");
  webpush.setVapidDetails(subject, pub, priv);
  configured = true;
}

/**
 * Sends to every subscription of a user. `ttl`: seconds a phone that's offline may still get it. `to`: the devices it is
 * for, by name; the others get it only when none of those did (none turned reminders on, or their rows are dead).
 */
export async function pushTo(db: SupabaseClient, userId: string, message: PushMessage, ttl = 2 * 3600, to?: RegExp) {
  configure();
  const { data, error } = await db.from("push_subscriptions").select("endpoint, keys, device").eq("user_id", userId).order("created_at", { ascending: false }).limit(MAX_DEVICES);
  if (error) throw error;
  const result = { sent: 0, gone: 0, failed: 0, errors: [] as string[] };
  const all = data ?? [], meant = to ? all.filter((d) => to.test(d.device ?? "")) : all;
  for (const [i, sub] of [...meant, ...all.filter((d) => !meant.includes(d))].entries()) {
    if (i === meant.length && result.sent) break;
    if (!isPushEndpoint(sub.endpoint)) { result.failed += 1; continue; }   // a row written straight into the table
    try {
      if (isApnsEndpoint(sub.endpoint)) {
        // Apple says "gone" two ways: 410, and 400 BadDeviceToken. Both become the 410 the catch below deletes on.
        const r = await sendApns(sub.endpoint, message, ttl, SEND_MS);
        if (r.status !== 200) throw Object.assign(new Error(r.reason || "Apple's push service refused it"), { statusCode: r.status === 400 && r.reason === "BadDeviceToken" ? 410 : r.status });
      } else await Promise.race([   // `timeout` is the socket's idle time; the race is the whole send's limit.
        webpush.sendNotification(sub as webpush.PushSubscription, JSON.stringify(message), { TTL: ttl, urgency: "normal", topic: message.tag, timeout: SEND_MS }),
        new Promise<never>((_, no) => setTimeout(() => no(new Error("The push service didn't answer in time")), SEND_MS * 1.5).unref()),
      ]);
      result.sent += 1;
      await db.from("push_subscriptions").update({ last_sent_at: new Date().toISOString() }).eq("endpoint", sub.endpoint);
    } catch (e) {
      const status = (e as WebPushError).statusCode;
      if (status === 404 || status === 410) {
        result.gone += 1;
        await db.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
      } else {
        result.failed += 1;
        result.errors.push(`${status ?? ""} ${(e as Error).message}`.trim().slice(0, 200));
      }
    }
  }
  return result;
}
