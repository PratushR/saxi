// The version of saxi.me/terms and saxi.me/privacy that the "Before we start" screen asks people to agree to.
// Change it (the date of the new text, with .2, .3 for a second change that day) whenever either page changes in substance: everyone sees the screen again
// on their next page load (lib/supabase/proxy.ts compares it with the login token's "consent" claim).
export const TERMS_VERSION = "2026-12-05.1";

/** Where "Contact support" writes to (Settings → Plan), and what every email from Saxi replies to. */
export const SUPPORT_EMAIL = "hello@saxi.me";

export const LEGAL = {
  terms: "https://www.saxi.me/terms",
  privacy: "https://www.saxi.me/privacy",
  refund: "https://www.saxi.me/refund",
  subprocessors: "https://www.saxi.me/subprocessors",
  notice: "https://www.saxi.me/legal-notice",
  deleteAccount: "https://www.saxi.me/delete-account",
} as const;

/**
 * Where this copy's source code is (AGPL-3.0 §13: whoever runs a changed copy for other people points this at their
 * own), and which version is running. Both are fixed when the app is built; no address, no link in Settings.
 */
export const SOURCE = { url: process.env.NEXT_PUBLIC_SOURCE_URL ?? "", version: process.env.NEXT_PUBLIC_VERSION ?? "" } as const;
