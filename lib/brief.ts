// Saxi's brief (Upgrades A3, his "system.md"): a 1–2 page living page about him, written nightly in Claude Code
// (workflows/note-lib.md, Night run) and stored in settings.brief. The debrief, the spoken answers and the PC filer
// read it. Pure helpers, so prompts built from it are the same in evals and the app.

export const BRIEF_MAX = 14_000;                          // characters; ~1,200 words with room
// The section the PC filer reads: "his" in the owner's brief (Claude's routine), "their" in everyone else's (W2).
export const FILING = ["How to file his time", "How to file their time"];

/** One `## Heading` section of the brief (without its heading; any of several names), or "" when there's none. */
export function briefSection(brief: string | null | undefined, heading: string | string[]): string {
  const lines = (brief ?? "").replace(/\r\n/g, "\n").split("\n");
  const names = [heading].flat().map((h) => h.toLowerCase());
  const start = lines.findIndex((l) => /^##\s/.test(l) && names.includes(l.replace(/^##\s+/, "").trim().toLowerCase()));
  if (start < 0) return "";
  const end = lines.findIndex((l, i) => i > start && /^##?\s/.test(l));
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n").trim();
}

/** The block a prompt gets: the brief as written, or a line saying there's none yet. */
export function briefBlock(brief: string | null | undefined): string {
  const text = (brief ?? "").trim().slice(0, BRIEF_MAX);
  return `SAXI'S BRIEF (a living page about the user, written from their data; facts in the data below win over it):\n${text || "(none yet)"}`;
}
