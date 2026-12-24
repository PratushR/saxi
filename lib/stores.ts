// Saxi's own apps, in the App Store and on Google Play. They open app.saxi.me and nothing else, so a copy that runs
// elsewhere leaves NEXT_PUBLIC_STORE_APPS empty: it names no store and keeps the home screen steps (lib/guides.ts).
export const STORE_APPS = process.env.NEXT_PUBLIC_STORE_APPS === "1";

export const APP_STORE_URL = "https://apps.apple.com/app/id6842933141";
export const PLAY_URL = "https://play.google.com/store/apps/details?id=me.saxi.app";
/** One address for every device: a phone goes on to its own store, a computer gets both and a code to scan. */
export const GET_APP_URL = "https://www.saxi.me/app";

/** Whose app fits a device, by the browser's name. iPads say "Macintosh" but have touch. */
export function storeFor(userAgent: string, touchPoints = 0): "ios" | "android" | "computer" {
  if (/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1)) return "ios";
  return /Android/.test(userAgent) ? "android" : "computer";
}
