// Sign in with Apple, the server's part. Two uses:
// - the secret Supabase shows Apple for the web sign-in (tools/apple-secret.ts renews it every 6 months);
// - ending Apple's link to an account deleted inside the iPhone app (App Store guideline 5.1.1(v); docs/APPLE_PLAN.md
//   A3 step 10). Saxi keeps no Apple token, so the app asks for one more Apple sign-in right before deleting, and the
//   one-time code from that sheet is traded and revoked here.
// Env: APPLE_TEAM_ID, APPLE_SIGNIN_KEY_ID, APPLE_SIGNIN_KEY_P8 (the .p8 as base64).
import { createPrivateKey, sign } from "node:crypto";
import { z } from "zod";

const APPLE = "https://appleid.apple.com";
export const APP_BUNDLE_ID = "me.saxi.app";                  // mobile/capacitor.config.json

const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`${k} must be set`); return v; };
const b64url = (s: string | Buffer) => Buffer.from(s).toString("base64url");

/** Who is asking Apple, signed with the Sign in with Apple key: `clientId` is the web's Services ID or the app's bundle ID. Apple allows up to about 6 months. */
export function appleClientSecret(clientId: string, lifeSeconds: number, now = Math.floor(Date.now() / 1000)) {
  const head = b64url(JSON.stringify({ alg: "ES256", kid: need("APPLE_SIGNIN_KEY_ID") }));
  const body = b64url(JSON.stringify({ iss: need("APPLE_TEAM_ID"), iat: now, exp: now + lifeSeconds, aud: APPLE, sub: clientId }));
  const key = createPrivateKey(Buffer.from(need("APPLE_SIGNIN_KEY_P8"), "base64").toString());
  const sig = sign("sha256", Buffer.from(`${head}.${body}`), { key, dsaEncoding: "ieee-p1363" });
  return { secret: `${head}.${body}.${b64url(sig)}`, expires: new Date((now + lifeSeconds) * 1000) };
}

const post = (path: string, fields: Record<string, string>) =>
  fetch(APPLE + path, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields) });

/** Trades a one-time code for tokens. Apple's word for what went wrong is `error`: a made-up code gets "invalid_grant" from a secret Apple accepts, "invalid_client" from one it doesn't. */
export async function appleTokens(clientId: string, secret: string, code: string) {
  const res = await post("/auth/token", { client_id: clientId, client_secret: secret, code, grant_type: "authorization_code" });
  const got = z.object({ refresh_token: z.string().optional(), access_token: z.string().optional(), error: z.string().optional() }).safeParse(await res.json().catch(() => null));
  return got.success ? got.data : { error: `HTTP ${res.status}` };
}

/**
 * The code from Apple's sign-in sheet in the iPhone app → a token → revoked. Apple then shows Saxi as removed under
 * the person's "Sign in with Apple" apps. Throws when Apple refuses either step.
 */
export async function revokeAppleSignIn(code: string) {
  const { secret } = appleClientSecret(APP_BUNDLE_ID, 300);
  const got = await appleTokens(APP_BUNDLE_ID, secret, code);
  const token = got.refresh_token ?? got.access_token;
  if (!token) throw new Error(`Apple didn't take the code: ${got.error ?? "no token"}`);
  const gone = await post("/auth/revoke", { client_id: APP_BUNDLE_ID, client_secret: secret, token, token_type_hint: got.refresh_token ? "refresh_token" : "access_token" });
  if (!gone.ok) throw new Error(`Apple didn't revoke the token: HTTP ${gone.status}`);
}
