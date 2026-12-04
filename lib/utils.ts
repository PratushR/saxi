export { cn } from "cn"

/** True when `path` is `base` or below it: "/time/reports" is under "/time", "/timeline" is not. */
export function isUnder(path: string, base: string) {
  return path === base || path.startsWith(`${base}/`);
}

/** The tab a path belongs to: the longest href it's under (/time/reports, not /time), or undefined. */
export const tabOf = (path: string, hrefs: string[]) => hrefs.filter((h) => isUnder(path, h)).sort((a, b) => b.length - a.length)[0];

/**
 * A sideways swipe counts (a note archives, a tab changes) once it travels 30% of the width, or is a quick flick of
 * 40 px or more (over 0.6 px/ms).
 */
export const swipeCommits = (dx: number, ms: number, width: number) =>
  Math.abs(dx) > width * 0.3 || (Math.abs(dx) >= 40 && Math.abs(dx) / Math.max(ms, 1) > 0.6);
