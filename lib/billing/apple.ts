// Apple's in-app purchase: plans bought in the iPhone app (docs/APPLE_PLAN.md A3, steps 7 and 8). The only file that
// talks to Apple's App Store server; Apple's own library checks every signature and signs our requests.
// One path for the app's report of a purchase, Apple's server notifications and the daily check, the same idea as
// lib/billing/apply.ts: Apple's signed word says *which* subscription, that subscription is then read from Apple as
// it stands now (messages can arrive late or out of order), and its `entitlements` row is written from that.
// Both of Apple's stores are taken: the real one, and the test store that TestFlight builds and App Review buy in
// (those rows carry note = 'sandbox' and never count as a payment). Server code and tools only.
// Env: APPLE_IAP_KEY_ID, APPLE_IAP_KEY_P8 (the .p8 as base64), APPLE_API_ISSUER, APPLE_APP_ID (the app's number in
// App Store Connect).
import {
  APIException, AppStoreServerAPIClient, Environment, ExtendReasonCode, SignedDataVerifier, Status, VerificationException, VerificationStatus,
  type JWSRenewalInfoDecodedPayload, type JWSTransactionDecodedPayload, type ResponseBodyV2DecodedPayload,
} from "@apple/app-store-server-library";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendEmail } from "@/lib/email";
import { GRACE_MS, NoAccountError, requeueWaiting } from "./apply";
import { PLANS, type Plan } from "./plans";

export const BUNDLE_ID = "me.saxi.app";
/** The two plans by their ids in App Store Connect (subscription group "Saxi"). */
export const APPLE_PRODUCTS: Record<string, Plan | undefined> = Object.fromEntries((Object.keys(PLANS) as Plan[]).map((p) => [PLANS[p].apple, p]));
export const NOTIFY_PATH = "/api/billing/apple";

export type AppleEnv = "Production" | "Sandbox";
export const envOfRow = (note: string | null | undefined): AppleEnv => (note === "sandbox" ? "Sandbox" : "Production");

// Apple Root CA - G3, from apple.com/certificateauthority (SHA-256 63:34:3A:BF:B8:9A:6A:03:…:65:3E:91:79, good until
// 2039). Everything Apple signs for the App Store must chain to it.
const APPLE_ROOT_G3 = "MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwSQXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9uIEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcNMTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBSb290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9yaXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtfTjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySrMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gAMGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM6BgD56KyKA==";

const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`${k} must be set`); return v; };
const store = (env: AppleEnv) => (env === "Production" ? Environment.PRODUCTION : Environment.SANDBOX);

// `online`: also ask Apple whether a signing certificate was withdrawn, and judge its dates as of today. Right for
// what arrives fresh (a notification, an answer from Apple's API). A transaction a phone hands over may have been
// signed months ago, so its certificates are judged as of the day it was signed.
const verifiers = new Map<string, SignedDataVerifier>();
function verifier(env: AppleEnv, online: boolean) {
  const key = `${env}:${online}`;
  let v = verifiers.get(key);
  if (!v) {
    v = new SignedDataVerifier([Buffer.from(APPLE_ROOT_G3, "base64")], online, store(env), BUNDLE_ID, env === "Production" ? Number(need("APPLE_APP_ID")) : undefined);
    verifiers.set(key, v);
  }
  return v;
}

const clients = new Map<AppleEnv, AppStoreServerAPIClient>();
export function appleClient(env: AppleEnv) {
  let c = clients.get(env);
  if (!c) {
    c = new AppStoreServerAPIClient(Buffer.from(need("APPLE_IAP_KEY_P8"), "base64").toString(), need("APPLE_IAP_KEY_ID"), need("APPLE_API_ISSUER"), BUNDLE_ID, store(env));
    clients.set(env, c);
  }
  return c;
}

/** Not Apple's, or not for this app: a signature that doesn't hold, another app's message, neither store. */
export class NotApple extends Error {}
/** The subscription already belongs to another Saxi account. */
export class OtherAccount extends Error {}

/** Which store a signed message names, read before it is checked: only to pick the checker. */
export function envOf(jws: string): AppleEnv | null {
  try {
    const body = JSON.parse(Buffer.from(jws.split(".")[1] ?? "", "base64url").toString()) as Record<string, { environment?: unknown } | undefined> & { environment?: unknown };
    const env = body.environment ?? body.data?.environment ?? body.summary?.environment ?? body.appData?.environment;
    return env === "Production" || env === "Sandbox" ? env : null;
  } catch {
    return null;
  }
}

async function checked<T>(env: AppleEnv | null, read: (env: AppleEnv) => Promise<T>): Promise<{ env: AppleEnv; value: T }> {
  if (!env) throw new NotApple("not from the App Store");
  try {
    return { env, value: await read(env) };
  } catch (e) {
    // Apple's certificate check couldn't be reached: worth another try, so it stays an ordinary error.
    if (e instanceof VerificationException && e.status !== VerificationStatus.RETRYABLE_VERIFICATION_FAILURE) throw new NotApple(`signature check: ${VerificationStatus[e.status]}`);
    throw e;
  }
}

/** A transaction as a phone hands it over (StoreKit's signed form), checked. */
export const readTransaction = (jws: string) => checked(envOf(jws), (env) => verifier(env, false).verifyAndDecodeTransaction(jws));
/** One of Apple's server notifications, checked. */
export const readNotification = (signedPayload: string) => checked(envOf(signedPayload), (env) => verifier(env, true).verifyAndDecodeNotification(signedPayload));

type Prev = { ends_at: string; first_paid_at?: string | null } | null;

/**
 * The `entitlements` row for a subscription as Apple reports it, in the words Dodo's rows use, so access_for and the
 * screens read both alike. Null: not one of the two plans, or a state Apple adds later (the row stays as it is).
 * - active: until the paid period's end, plus 3 days of slack while it renews (a late notification must never lock
 *   out someone who paid; the daily check corrects the row within a day). A cancel ends at the period's end.
 * - a payment that didn't go through: Apple's own grace days if it has any switched on, else 3 days from the due date.
 * - refunded (Apple calls it revoked): ended at once.
 */
export function entitlementFromApple(status: number, tx: JWSTransactionDecodedPayload, renewal: JWSRenewalInfoDecodedPayload | null, prev: Prev, now: Date, env: AppleEnv) {
  const plan = APPLE_PRODUCTS[tx.productId ?? ""];
  if (!plan || !tx.originalTransactionId || !tx.expiresDate) return null;
  const iso = (ms: number) => new Date(ms).toISOString();
  const earlier = (a: string, b: string) => (Date.parse(a) <= Date.parse(b) ? a : b);
  const expires = iso(tx.expiresDate);
  const slack = iso(tx.expiresDate + GRACE_MS);
  const renewing = renewal?.autoRenewStatus === 1;
  let word: string, ends: string;
  switch (status) {
    case Status.ACTIVE: word = "active"; ends = renewing ? slack : expires; break;
    case Status.BILLING_GRACE_PERIOD: word = "past_due"; ends = renewal?.gracePeriodExpiresDate ? iso(renewal.gracePeriodExpiresDate) : slack; break;
    case Status.BILLING_RETRY: word = "on_hold"; ends = prev ? earlier(prev.ends_at, slack) : slack; break;
    case Status.EXPIRED: word = "expired"; ends = expires; break;
    case Status.REVOKED: word = "expired"; ends = earlier(prev?.ends_at ?? now.toISOString(), iso(tx.revocationDate ?? now.getTime())); break;
    default: return null;
  }
  const money = env === "Production";                          // the test store moves no money
  return {
    source: "apple" as const,
    subscription_id: tx.originalTransactionId,
    plan,
    status: word,
    ends_at: ends,
    renews_at: expires,
    cancel_at_period_end: status === Status.ACTIVE && !renewing,
    currency: tx.currency?.length === 3 ? tx.currency : null,
    amount: typeof tx.price === "number" ? Math.round(tx.price / 10) : null,   // Apple counts in thousandths
    void_renews_at: status === Status.REVOKED ? expires : null,
    country: null,                                             // Apple names its stores with three letters; nothing here needs it
    note: money ? null : "sandbox",
    // The first payment that still stands (a friend's reward waits 14 days from it), and the latest one.
    first_paid_at: !money || status === Status.REVOKED ? null : prev?.first_paid_at ?? (tx.purchaseDate ? iso(tx.purchaseDate) : null),
    last_paid_at: money && tx.purchaseDate ? iso(tx.purchaseDate) : null,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Reads one subscription from Apple and writes its row. Whose it is: the account that already holds the row; else
 * the account the purchase was made for (the app sends the account's id with every purchase, and Apple signs it into
 * the transaction); else `claimer`, the signed-in person whose phone handed the transaction over (a subscription
 * started outside the app, or one whose account was since deleted). One subscription, one account: OtherAccount when
 * `claimer` isn't that account. Null: Apple has no such subscription among the two plans.
 */
export async function syncApple(db: SupabaseClient, env: AppleEnv, originalTransactionId: string, claimer?: string) {
  const res = await appleClient(env).getAllSubscriptionStatuses(originalTransactionId).catch((e) => {
    if (e instanceof APIException && e.httpStatusCode === 404) return null;   // unknown to this store
    throw e;
  });
  const last = (res?.data ?? []).flatMap((g) => g.lastTransactions ?? []).find((t) => t.originalTransactionId === originalTransactionId);
  if (!last?.signedTransactionInfo || last.status === undefined) return null;
  const v = verifier(env, true);
  const tx = await v.verifyAndDecodeTransaction(last.signedTransactionInfo);
  const renewal = last.signedRenewalInfo ? await v.verifyAndDecodeRenewalInfo(last.signedRenewalInfo) : null;

  const prev = await db.from("entitlements").select("user_id, ends_at, first_paid_at").eq("subscription_id", originalTransactionId).maybeSingle();
  if (prev.error) throw prev.error;
  let userId = prev.data?.user_id as string | undefined;
  const token = tx.appAccountToken?.toLowerCase();
  if (!userId && token && UUID.test(token)) {
    const made = await db.from("accounts").select("user_id").eq("user_id", token).maybeSingle();
    if (made.error) throw made.error;
    userId = made.data?.user_id as string | undefined;
  }
  userId ??= claimer;
  if (!userId) throw new NoAccountError(`no account for Apple subscription ${originalTransactionId}`);
  if (claimer && claimer !== userId) throw new OtherAccount();

  const row = entitlementFromApple(last.status, tx, renewal, prev.data as Prev, new Date(), env);
  if (!row) return null;
  const { error } = await db.from("entitlements").upsert({ ...row, user_id: userId, updated_at: new Date().toISOString() }, { onConflict: "subscription_id" });
  if (error) throw error;
  if (Date.parse(row.ends_at) > Date.now()) await requeueWaiting(db, userId);
  return { userId, status: row.status, ends_at: row.ends_at };
}

/** Tells Pratush about something a person should look at. Never blocks or fails what called it. */
export const flagApple = (env: AppleEnv, what: string, lines: string[]) =>
  sendEmail("hello@saxi.me", `${env === "Sandbox" ? "[sandbox] " : ""}Apple: ${what}`, lines.join("\n"), undefined, true).catch((e) => console.error("apple flag email", e));

/** One checked notification → access. Returns whose it was (if anyone's) and a short note for the event's row. */
export async function handleAppleNotification(db: SupabaseClient, env: AppleEnv, n: ResponseBodyV2DecodedPayload): Promise<{ userId?: string; note?: string }> {
  const type = String(n.notificationType ?? "");
  const signed = n.data?.signedTransactionInfo;
  if (type === "TEST" || !signed) return { note: type === "TEST" ? "test" : "ignored" };
  const tx = await verifier(env, true).verifyAndDecodeTransaction(signed);
  if (!tx.originalTransactionId || !APPLE_PRODUCTS[tx.productId ?? ""]) return { note: "not a plan" };
  const done = await syncApple(db, env, tx.originalTransactionId);
  if (!done) return { note: "Apple has no such subscription" };
  const about = `user ${done.userId} · Apple subscription ${tx.originalTransactionId} · ${tx.productId}`;
  if (type === "REFUND" || type === "REVOKE") {
    await flagApple(env, type.toLowerCase(), [about, "Apple gave the money back. Their access has ended (it returns by itself if they subscribe again).", "Details: App Store Connect → Sales and Trends."]);
  }
  if (type === "SUBSCRIBED") {                                // the screens never offer a second plan; if one got through, a person sorts it out
    const web = await db.from("entitlements").select("subscription_id").eq("user_id", done.userId).eq("source", "dodo").in("status", ["active", "on_hold", "past_due", "paused"]).limit(1);
    if (web.data?.length) await flagApple(env, "a second plan", [about, `They also hold the web plan ${String(web.data[0].subscription_id)}, so they pay twice.`, "Write to them. The web plan is cancelled in Dodo; an Apple one only by them, in their Apple account."]);
  }
  return { userId: done.userId, note: `${done.status} until ${done.ends_at}` };
}

/**
 * Moves a renewing plan's next charge `days` later: how a friend's reward reaches someone whose plan is Apple's.
 * Apple allows this twice a year per person, up to 90 days each. Null: Apple said no.
 */
export async function extendApple(env: AppleEnv, originalTransactionId: string, days: number, requestId: string): Promise<Date | null> {
  try {
    const r = await appleClient(env).extendSubscriptionRenewalDate(originalTransactionId, { extendByDays: Math.min(days, 90), extendReasonCode: ExtendReasonCode.CUSTOMER_SATISFACTION, requestIdentifier: requestId });
    return r.success && r.effectiveDate ? new Date(r.effectiveDate) : null;
  } catch (e) {
    if (e instanceof APIException && e.httpStatusCode === 403) return null;
    throw e;
  }
}
