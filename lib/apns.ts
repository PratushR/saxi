// Reminders to the iPhone app (mobile/), through Apple's push service. A device with reminders on is a row in
// push_subscriptions like any browser; its endpoint is Apple's own address for that iPhone, APNS_DEVICE + the token.
// The key "Saxi push" signs a short token (ES256) that says which team is sending. Env: APNS_KEY_ID, APNS_KEY_P8
// (the .p8 as base64), APPLE_TEAM_ID.
import { createPrivateKey, sign } from "node:crypto";
import { connect } from "node:http2";

export const APNS_HOST = "api.push.apple.com";
export const APNS_DEVICE = `https://${APNS_HOST}/3/device/`;
const TOPIC = "me.saxi.app";                                  // the app's bundle ID (mobile/capacitor.config.json)
const TOKEN_LIFE_MS = 40 * 60_000;                            // Apple takes a token for an hour and dislikes a new one per send

/** The endpoint for a device token as the app reports it (hex), or null when it isn't one. */
export const apnsEndpoint = (token: string) => (/^[0-9a-f]{64,200}$/.test(token) ? APNS_DEVICE + token : null);
export const isApnsEndpoint = (endpoint: string) => endpoint.startsWith(APNS_DEVICE) && apnsEndpoint(endpoint.slice(APNS_DEVICE.length)) !== null;

const b64url = (v: string | Buffer) => Buffer.from(v).toString("base64url");

let cached: { token: string; at: number } | undefined;
/** Who is sending: the team and the key, signed. Made again every 40 minutes. */
export function providerToken(now = Date.now()) {
  if (cached && now - cached.at < TOKEN_LIFE_MS) return cached.token;
  const [kid, p8, team] = [process.env.APNS_KEY_ID, process.env.APNS_KEY_P8, process.env.APPLE_TEAM_ID];
  if (!kid || !p8 || !team) throw new Error("APNS_KEY_ID, APNS_KEY_P8 and APPLE_TEAM_ID must be set");
  const head = `${b64url(JSON.stringify({ alg: "ES256", kid }))}.${b64url(JSON.stringify({ iss: team, iat: Math.floor(now / 1000) }))}`;
  const sig = sign("sha256", Buffer.from(head), { key: createPrivateKey(Buffer.from(p8, "base64").toString()), dsaEncoding: "ieee-p1363" });
  cached = { token: `${head}.${b64url(sig)}`, at: now };
  return cached.token;
}

/** What the iPhone shows; "url" is the page a tap opens (SaxiPushPlugin reads it). */
export const apnsPayload = (m: { title: string; body?: string; url: string }) =>
  JSON.stringify({ aps: { alert: m.body ? { title: m.title, body: m.body } : { title: m.title }, sound: "default" }, url: m.url });

/**
 * One reminder to one iPhone. `status` is Apple's: 200 sent; 410, or 400 with BadDeviceToken, means the app is gone
 * from that phone. Throws when Apple can't be reached within `timeoutMs`.
 */
export function sendApns(endpoint: string, message: { title: string; body?: string; url: string; tag: string }, ttl: number, timeoutMs: number) {
  return new Promise<{ status: number; reason: string }>((done, fail) => {
    const client = connect(`https://${APNS_HOST}`);
    const end = (e?: Error, r?: { status: number; reason: string }) => { clearTimeout(timer); client.close(); if (r) done(r); else fail(e ?? new Error("Apple's push service didn't answer")); };
    const timer = setTimeout(() => { client.destroy(); end(new Error("Apple's push service didn't answer in time")); }, timeoutMs);
    client.on("error", (e) => end(e));
    const req = client.request({
      ":method": "POST",
      ":path": new URL(endpoint).pathname,
      authorization: `bearer ${providerToken()}`,
      "apns-topic": TOPIC,
      "apns-push-type": "alert",
      "apns-expiration": String(Math.floor(Date.now() / 1000) + ttl),
      "apns-collapse-id": message.tag.slice(0, 64),               // a newer reminder of the same kind replaces the older
    });
    let status = 0, text = "";
    req.on("response", (h) => { status = Number(h[":status"]); });
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => { text += chunk; });
    req.on("end", () => {
      let reason = "";
      try { reason = String((JSON.parse(text) as { reason?: unknown }).reason ?? ""); } catch { /* 200 has no body */ }
      end(undefined, { status, reason });
    });
    req.on("error", (e) => end(e));
    req.end(apnsPayload(message));
  });
}
