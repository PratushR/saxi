// Learn from the first edit of a voice note: align the transcript with the edited text, then an LLM judge
// keeps only misheard names and terms ("get hub => GitHub") and drops rewording. Ported from the Voice Notes
// app (api/lib/learn.js), itself a port of dictate.py's corrections() + mishearings().
import { z } from "zod";
import { generateJsonWithFallback } from "@/lib/ai/json";
import { loadJson, loadPrompt } from "@/lib/prompts";

const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}_']/gu, "");
const clean = (w: string) => w.replace(/^[.,!?;:"()]+|[.,!?;:"()]+$/g, "");
/** 2,000 words against 2,000. The route lets 50,000 characters in on each side, which could be 25,000 words each (W5). */
const MAX_CELLS = 4_000_000;

/**
 * Aligns the transcribed words (fully) against the best-matching stretch of the edited text and returns
 * replaced runs of 1–4 words as "old => new". Pure deletions and insertions are ignored.
 */
export function corrections(before: string, after: string): string[] {
  const o = before.split(/\s+/).filter(Boolean), t = after.split(/\s+/).filter(Boolean);
  const n = o.length, m = t.length;
  if (!n || !m) return [];
  if (n * m > MAX_CELLS) return [];                                 // the table below is n × m numbers: a very long note isn't learned from
  const on = o.map(norm), tn = t.map(norm);
  const sc = (i: number, j: number) => (on[i] === tn[j] ? 2 : -1);
  const d = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = 1; i <= n; i++) {
    d[i][0] = -i;
    for (let j = 1; j <= m; j++) d[i][j] = Math.max(d[i - 1][j - 1] + sc(i - 1, j - 1), d[i - 1][j] - 1, d[i][j - 1] - 1);
  }
  let bj = 0;
  for (let j = 0; j <= m; j++) if (d[n][j] >= d[n][bj]) bj = j;   // later j on ties, so a fixed last word still aligns
  if (d[n][bj] < Math.floor(n / 2)) return [];                      // the text no longer contains the transcript
  const ops: [number | null, number | null][] = [];
  let a = n, b = bj;
  while (a > 0) {
    if (b > 0 && d[a][b] === d[a - 1][b - 1] + sc(a - 1, b - 1)) ops.push([--a, --b]);
    else if (d[a][b] === d[a - 1][b] - 1) ops.push([--a, null]);
    else ops.push([null, --b]);
  }
  const res: string[] = [], ow: string[] = [], tw: string[] = [];
  const flush = () => {
    if (ow.length && tw.length && ow.length <= 4 && tw.length <= 4) {
      const l = ow.map(clean).join(" "), r = tw.map(clean).join(" ");
      if (norm(l) !== norm(r)) res.push(`${l} => ${r}`);
    }
    ow.length = tw.length = 0;
  };
  for (const [i, j] of ops.reverse()) {
    if (i !== null && j !== null && on[i] === tn[j]) {
      flush();
      const l = clean(o[i]), r = clean(t[j]);
      if (l !== r && l.toLowerCase() === r.toLowerCase()) res.push(`${l} => ${r}`);   // capitalisation fix
    } else {
      if (i !== null) ow.push(o[i]);
      if (j !== null) tw.push(t[j]);
    }
  }
  flush();
  return res;
}

const Judged = z.strictObject({ keep: z.array(z.string()) });

/** The edits worth learning. Rewordings would make cleanup rewrite correct text later; no LLM → learn nothing. */
export async function mishearings(fixes: string[]) {
  if (!fixes.length) return { fixes: [] as string[] };
  const prompt = loadPrompt("learn-judge.v1");
  const { value, usage, fallbackFrom } = await generateJsonWithFallback(
    { system: prompt.body, user: fixes.join("\n"), schema: loadJson<object>("learn-judge.v1.schema.json") },
    (text) => Judged.parse(JSON.parse(text)),
  );
  const kept = new Set(value.keep.map((l) => l.trim()));
  return { fixes: fixes.filter((f) => kept.has(f)), usage: { ...usage, prompt: prompt.id, fallback_from: fallbackFrom } };
}

/** Adds what was learned to the profile lists, case-insensitively unique, newest last. */
export function addToProfile(list: string[], add: string[]): string[] {
  const seen = new Set(list.map((s) => s.toLowerCase()));
  return [...list, ...add.filter((s) => !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase()))];
}
