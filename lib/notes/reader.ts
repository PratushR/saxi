// The reader (Upgrades C6) and its flow engine, ported from his text streamer's FlowEngine (C:/Claude Code/2026-10-21
// text streamer, index.html) on 2026-10-31, his ask: "it had gamification features which automatically increased
// speed". A note shown one block at a time, words fading in at his pace. Moving on before a block's time teaches the
// pace (the streamer's "Spacebar momentum"), blocks read in their time keep him in flow, and in flow the stream
// quickens by itself; at the end, a Flow Score, a tier, the growth since last time and badges. Pure, so the splitting
// and the pace are tested apart from the screen.

export type Block = { kind: "heading" | "item" | "text"; words: string[] };

export const START_WPM = 240;
export const MIN_WPM = 120;
export const MAX_WPM = 600;
const ALPHA = 0.28;                                      // how much one block moves the pace (the streamer's moving average)
export const BREATH_MS = 1800;                           // the pause after a block's words, to let them land
const QUICKEN = 1.02;                                    // in flow, each block quickens the stream this much
const FLOW_AT = 3;                                       // blocks in a row read in their time: in flow

/** Markdown down to the words he reads: no markers, links as their text, [[note]] as its name. */
export function plain(line: string): string {
  return line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, label) => label ?? target)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|\s)[*_](\S[^*_]*\S|\S)[*_](?=\s|[.,;:!?]|$)/g, "$1$2")
    .trim();
}

/** Words a phone shows at reading size with room to spare: a longer block is cut into pieces this long at most. */
export const SCREEN_WORDS = 40;

const even = (words: string[], max: number) => {
  const n = Math.ceil(words.length / max), size = Math.ceil(words.length / n);
  return Array.from({ length: n }, (_, i) => words.slice(i * size, (i + 1) * size));
};

/**
 * A long paragraph in screen-sized pieces, cut between sentences; a sentence longer than a screen in even parts. (A
 * dictated note is often one paragraph of 150+ words: as one block it ran off the phone's screen, 2026-10-31.)
 */
export function pieces(words: string[], max = SCREEN_WORDS): string[][] {
  if (words.length <= max) return [words];
  const sentences: string[][] = [[]];
  for (const w of words) {
    sentences.at(-1)!.push(w);
    if (/[.!?…]["'’”)\]]*$/.test(w)) sentences.push([]);
  }
  const out: string[][] = [];
  for (const s of sentences.filter((x) => x.length).flatMap((x) => (x.length > max ? even(x, max) : [x]))) {
    const last = out.at(-1);
    if (last && last.length + s.length <= max) last.push(...s);
    else out.push([...s]);
  }
  return out;
}

/**
 * A note as blocks: its title, each heading, each list item (a checkbox shown as ☐ / ☑), each paragraph (lines
 * joined until a blank line), a long one in screen-sized pieces. Code blocks and tables are left out: they don't stream.
 */
export function readerBlocks(title: string, body: string): Block[] {
  const blocks: Block[] = [];
  const add = (kind: Block["kind"], text: string) => {
    const words = plain(text).split(/\s+/).filter(Boolean);
    if (words.length) for (const w of pieces(words)) blocks.push({ kind, words: w });
  };
  if (title.trim()) add("heading", title);
  let para: string[] = [];
  let fence = false;
  const flush = () => { if (para.length) add("text", para.join(" ")); para = []; };
  for (const raw of body.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    if (line.startsWith("```")) { flush(); fence = !fence; continue; }
    if (fence) continue;
    if (!line || /^\|/.test(line) || /^[-*_]{3,}$/.test(line)) { flush(); continue; }
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    const task = line.match(/^[-*+]\s+\[( |x|X)\]\s+(.*)$/);
    const item = line.match(/^(?:[-*+]|\d+[.)])\s+(.*)$/);
    if (heading) { flush(); add("heading", heading[1]); }
    else if (task) { flush(); add("item", `${task[1] === " " ? "☐" : "☑"} ${task[2]}`); }
    else if (item) { flush(); add("item", `• ${item[1]}`); }
    else para.push(line.replace(/^>\s?/, ""));
  }
  flush();
  return blocks;
}

/**
 * How slow a block reads, 0.92–1.42: long words, numbers, quotes or code, Markdown marks and dense punctuation each
 * add a little (the streamer's analyzeParagraph).
 */
export function density(words: string[]): number {
  const text = words.join(" "), n = Math.max(1, words.length);
  let d = 1;
  if (text.length / n > 5.4) d += 0.08;
  if (/\d/.test(text)) d += 0.07;
  if (/[`>"]/.test(text)) d += 0.12;
  if (/[-*[\]_#]/.test(text)) d += 0.05;
  if ((text.match(/[,;:.!?—–]/g) ?? []).length / n > 0.16) d += 0.06;
  return Math.min(1.42, Math.max(0.92, d));
}

/** Milliseconds between two words fading in: his pace, slowed by the block's density. */
export const wordMs = (wpm: number, d = 1) => (60_000 / wpm) * d;

/** A block's time before the next comes by itself: its words at his pace, by density, then a breath. */
export const blockMs = (words: string[], wpm: number) => words.length * wordMs(wpm, density(words)) + BREATH_MS;

/** A reading session: the pace, how many blocks in a row he's read in their time, and the tallies for the debrief. */
export type Flow = { wpm: number; startWpm: number; inFlow: number; best: number; blocks: number; inZone: number; words: number; startedAt: number };

export const startFlow = (wpm: number, now: number): Flow => ({ wpm, startWpm: wpm, inFlow: 0, best: 0, blocks: 0, inZone: 0, words: 0, startedAt: now });

/**
 * After a block. Moving on himself can only speed the pace up: what he read (its words over the time it was up), when
 * faster than the pace, folded into it, up to MAX_WPM. A tap after the words had all shown slowed him down (his bug,
 * 2026-10-31: "if I let all of the text load and then tap next, it would reduce the speed"); slowing is ‹'s job. A
 * skip under half a second, faster than 750 wpm, or of a block under 6 words teaches nothing. A
 * block read in its time (from a quarter of it on, or by itself) keeps him in flow; three in a row and every block he
 * lets run quickens the stream 2%. Going back means it ran ahead of him: 8% slower, out of flow.
 * `change`: the pace's change in %, for a moment's feedback.
 */
export function step(f: Flow, words: string[], shownMs: number, how: "himself" | "itself" | "back"): { flow: Flow; change: number } {
  const n = words.length;
  let wpm = f.wpm;
  if (how === "back") {
    wpm = Math.max(MIN_WPM, Math.round(wpm * 0.92));
    return { flow: { ...f, wpm, inFlow: 0 }, change: Math.round(((wpm - f.wpm) / f.wpm) * 100) };
  }
  if (how === "himself" && shownMs >= 500 && n >= 6) {                    // a title's few words say nothing of his pace
    const seen = (n / shownMs) * 60_000;
    if (seen > wpm && seen <= 750) wpm = Math.round(Math.min(MAX_WPM, ALPHA * seen + (1 - ALPHA) * wpm));
  }
  const inZone = how === "itself" || shownMs >= 0.25 * blockMs(words, f.wpm);
  const inFlow = inZone ? f.inFlow + 1 : 0;
  if (how === "itself" && inFlow >= FLOW_AT) wpm = Math.min(MAX_WPM, Math.round(wpm * QUICKEN));
  const flow = { ...f, wpm, inFlow, best: Math.max(f.best, inFlow), blocks: f.blocks + 1, inZone: f.inZone + (inZone ? 1 : 0), words: f.words + n };
  return { flow, change: Math.round(((wpm - f.wpm) / f.wpm) * 100) };
}

/** Phrases for the breath between blocks; the deeper ones join once he's in flow (the streamer's mindful presence). */
const PRESENCE = [
  "resting in pure awareness", "calm detachment", "deep serenity", "inner stillness", "quiet bliss", "witnessing consciousness",
  "entering the space between", "mind like still water", "spacious quiet", "centering in the heart", "flame in a windless place",
  "unattached observation", "effortless presence", "peaceful awareness", "pausing at the turn of breath", "unshakable equanimity",
  "pure conscious knowing", "silent contemplation", "resting in stillness", "lucid detachment", "stilling the inner churn",
  "abiding as the observer", "the silence between thoughts", "gentle presence", "uncluttered mind", "resting in the pause", "boundless calm",
];
const DEEP = [
  "pure ecstasy", "ocean of bliss", "radiant stillness", "boundless awareness", "timeless presence", "ecstatic absorption",
  "effortless flow", "luminous silence", "supreme peace", "unbroken stillness", "stillness beyond thought",
  "dissolving into quietude", "unconditioned bliss", "spacious transcendence",
];
/** A phrase for this breath, never the one just shown; `pick` is a number in [0, 1). */
export function presence(inFlow: number, last: string, pick: number): string {
  const pool = (inFlow >= FLOW_AT ? [...DEEP, ...PRESENCE] : PRESENCE).filter((p) => p !== last);
  return pool[Math.floor(pick * pool.length)];
}

export type Debrief = { wpm: number; growth: number | null; last: number | null; score: number; tier: string; words: number; seconds: number };

/**
 * The end of a session, as the streamer scored it: the Flow Score (70–100: how many blocks were read in their time, the
 * longest run in flow, the pace), its tier, and the pace against the last session.
 */
export function debrief(f: Flow, last: number | null, now: number): Debrief {
  const zone = f.blocks ? f.inZone / f.blocks : 0.85;
  const score = Math.min(100, Math.max(70, Math.round(zone * 45) + Math.min(35, f.best * 7) + Math.min(20, Math.max(5, Math.round((f.wpm / 350) * 20)))));
  const growth = last ? Math.round(((f.wpm - last) / last) * 100) : null;
  const tier = score >= 92 ? "⚡ Pure Ecstasy · Deep Absorption" : score >= 80 ? "🌊 Radiant Bliss · Centered Flow"
    : f.wpm > 320 ? "✦ Luminous Velocity · Lucid Calm" : "✦ Steady Equanimity";
  return { wpm: f.wpm, growth, last, score, tier, words: f.words, seconds: Math.round((now - f.startedAt) / 1000) };
}
