// After sign-in, on to the part of Settings someone was opening: saxi.me and Saxi's emails link to /settings#plan.
// What follows the # never reaches the server, but the browser keeps it on the way to the sign-in page. That page puts
// the word in a cookie, `next`, and the proxy takes them there once they're in (lib/supabase/proxy.ts). Only these
// words count: whatever else the address or the cookie says is ignored, so neither can send anyone to another address.
const PARTS = ["plan", "reminders", "invite", "privacy"];

/** The part of Settings this word names, if it is one of them. */
export const settingsPart = (word: string | undefined) => PARTS.find((p) => p === word);

/** What the sign-in page writes to document.cookie for its address's # part, if that names one. */
export function nextCookie(hash: string) {
  const part = settingsPart(hash.slice(1));
  return part && `next=${part}; Max-Age=900; path=/; SameSite=Lax; Secure`;   // Lax: it must come back from Google and Apple
}

/**
 * The page a sign-in leads to; the proxy goes on from there. With a word waiting it is /login, not /capture: on a phone
 * with the Android app, Chrome can hand /capture to the app (its AndroidManifest.xml), and inside it Saxi sells nothing.
 */
export const signedInPath = (cookies: string) => (/(?:^|; )next=/.test(cookies) ? "/login" : "/capture");
