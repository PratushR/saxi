// Google and Apple sign-in inside the iPhone app (docs/APPLE_PLAN.md A3, step 3). The web flow can't run there: Google
// refuses its page in an app's web view, and App Review expects Apple's own sheet.
import { z } from "zod";
import { native } from "@/lib/native";
import { createClient } from "@/lib/supabase/client";

/** Where Supabase sends the sign-in browser sheet back to; the app catches it (tools/auth-config.ts allows it). */
export const APP_RETURN = "me.saxi.app://auth";

/** The app's return address → this site's own callback, which swaps the one-time code for the session. */
export const callbackPath = (back: string) => `/auth/callback${new URL(back).search}`;

export async function sha256Hex(text: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * One more Apple sign-in, for its one-time code: the server trades it to end Apple's link to an account that is being
 * deleted (lib/apple-signin.ts). Null from a build whose sheet doesn't hand the code over. Closing the sheet throws
 * with code CANCELLED.
 */
export async function appleCode(): Promise<string | null> {
  const { code } = z.object({ code: z.string().optional() }).parse(await native("SaxiAuth", "apple", {}));
  return code || null;
}

/** Signs in through the app's native side and returns the page to open next. Throws what went wrong. */
export async function appSignIn(provider: "google" | "apple"): Promise<string> {
  const supabase = createClient();
  if (provider === "apple") {
    // Apple signs the hash of a nonce into its token; Supabase gets the nonce itself and compares.
    const nonce = crypto.randomUUID() + crypto.randomUUID();
    const { token } = z.object({ token: z.string().min(1) }).parse(await native("SaxiAuth", "apple", { nonce: await sha256Hex(nonce) }));
    const { error } = await supabase.auth.signInWithIdToken({ provider: "apple", token, nonce });
    if (error) throw error;
    return "/capture";
  }
  const { data, error } = await supabase.auth.signInWithOAuth({ provider, options: { redirectTo: APP_RETURN, skipBrowserRedirect: true } });
  if (error) throw error;
  const { url } = z.object({ url: z.string().startsWith(APP_RETURN) }).parse(await native("SaxiAuth", "web", { url: data.url }));
  return callbackPath(url);
}
