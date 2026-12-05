import { generateKeyPairSync, verify } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it, vi } from "vitest";

const TOKEN = "ab".repeat(32);                                // a made-up device token: 64 hex characters
const apple = vi.hoisted(() => ({ answer: { status: 200, reason: "" }, calls: [] as string[] }));
const web = vi.hoisted(() => ({ calls: [] as string[] }));

vi.mock("web-push", () => ({ default: {
  setVapidDetails: () => {},
  sendNotification: async (sub: { endpoint: string }) => { web.calls.push(sub.endpoint); },
} }));
// Only the send itself is replaced: the address checks and the token are the real ones.
vi.mock("@/lib/apns", async (real) => ({
  ...(await real<typeof import("@/lib/apns")>()),
  sendApns: async (endpoint: string) => { apple.calls.push(endpoint); return apple.answer; },
}));

import { APNS_DEVICE, apnsEndpoint, apnsPayload, isApnsEndpoint, providerToken } from "@/lib/apns";
import { isPushEndpoint, pushTo } from "@/lib/push";

const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });

beforeAll(() => {
  process.env.APNS_KEY_ID = "KEY1234567";
  process.env.APPLE_TEAM_ID = "TEAM123456";
  process.env.APNS_KEY_P8 = Buffer.from(keys.privateKey.export({ type: "pkcs8", format: "pem" })).toString("base64");
  process.env.VAPID_SUBJECT = "https://saxi.example";
  process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = "public";
  process.env.VAPID_PRIVATE_KEY = "private";
});

describe("reminders to the iPhone app", () => {
  it("an iPhone's address is Apple's push service plus its token, and nothing else passes for one", () => {
    expect(apnsEndpoint(TOKEN)).toBe(APNS_DEVICE + TOKEN);
    for (const no of ["", "abc", TOKEN.toUpperCase(), `${TOKEN}/../x`, "g".repeat(64)]) expect(apnsEndpoint(no)).toBeNull();
    expect(isApnsEndpoint(APNS_DEVICE + TOKEN)).toBe(true);
    expect(isPushEndpoint(APNS_DEVICE + TOKEN)).toBe(true);       // the table's own check lets it in too (*.push.apple.com)
    for (const no of ["https://web.push.apple.com/QGx", `https://api.push.apple.com/3/device/${TOKEN}?x=1`, `https://evil.io/3/device/${TOKEN}`])
      expect(isApnsEndpoint(no)).toBe(false);
  });

  it("the sender's token names the team and the key, is signed with the key, and is reused for 40 minutes", () => {
    const now = Date.UTC(2026, 11, 5, 6, 0, 0);
    const token = providerToken(now);
    const [head, body, sig] = token.split(".");
    const read = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());
    expect(read(head)).toEqual({ alg: "ES256", kid: "KEY1234567" });
    expect(read(body)).toEqual({ iss: "TEAM123456", iat: now / 1000 });
    expect(verify("sha256", Buffer.from(`${head}.${body}`), { key: keys.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url"))).toBe(true);
    expect(providerToken(now + 39 * 60_000)).toBe(token);
    expect(providerToken(now + 41 * 60_000)).not.toBe(token);
  });

  it("the reminder carries its title, its line and the page a tap opens", () => {
    expect(JSON.parse(apnsPayload({ title: "Morning brief", body: "2 picks.", url: "/time/tasks" })))
      .toEqual({ aps: { alert: { title: "Morning brief", body: "2 picks." }, sound: "default" }, url: "/time/tasks" });
    expect(JSON.parse(apnsPayload({ title: "Review is ready", url: "/review" })).aps.alert).toEqual({ title: "Review is ready" });
  });

  it("an iPhone's row goes through Apple, a browser's through web push; a phone Apple calls gone loses its row", async () => {
    const browser = "https://fcm.googleapis.com/fcm/send/abc";
    const deleted: string[] = [];
    const rows = { data: [{ endpoint: APNS_DEVICE + TOKEN, keys: {} }, { endpoint: browser, keys: { p256dh: "x", auth: "y" } }], error: null };
    const db = { from: () => ({
      select: () => ({ eq: () => ({ order: () => ({ limit: async () => rows }) }) }),
      update: () => ({ eq: async () => ({}) }),
      delete: () => ({ eq: async (_: string, endpoint: string) => { deleted.push(endpoint); return {}; } }),
    }) } as unknown as SupabaseClient;
    const message = { title: "Reminders are on.", url: "/time/tasks", tag: "test" };

    expect(await pushTo(db, "someone", message)).toMatchObject({ sent: 2, gone: 0, failed: 0 });
    expect(apple.calls).toEqual([APNS_DEVICE + TOKEN]);
    expect(web.calls).toEqual([browser]);

    apple.answer = { status: 400, reason: "BadDeviceToken" };
    expect(await pushTo(db, "someone", message)).toMatchObject({ sent: 1, gone: 1, failed: 0 });
    apple.answer = { status: 410, reason: "Unregistered" };
    expect(await pushTo(db, "someone", message)).toMatchObject({ sent: 1, gone: 1, failed: 0 });
    expect(deleted).toEqual([APNS_DEVICE + TOKEN, APNS_DEVICE + TOKEN]);

    apple.answer = { status: 403, reason: "InvalidProviderToken" };   // Saxi's own key is wrong: the phone is not gone
    const r = await pushTo(db, "someone", message);
    expect(r).toMatchObject({ sent: 1, gone: 0, failed: 1 });
    expect(r.errors[0]).toBe("403 InvalidProviderToken");
    expect(deleted).toHaveLength(2);
  });
});
