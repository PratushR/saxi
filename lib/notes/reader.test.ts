import { describe, expect, it } from "vitest";
import { blockMs, debrief, density, MAX_WPM, MIN_WPM, pieces, plain, presence, readerBlocks, SCREEN_WORDS, startFlow, step } from "./reader";

describe("reader blocks", () => {
  it("splits a note into its title, headings, items and paragraphs, without the Markdown", () => {
    const blocks = readerBlocks("Plan", "# Week\nFirst **line**\nof a [[Saxi|paragraph]].\n\n- [ ] Record YTV1\n- [x] Set up OBS\n1. Edit\n\n```\ncode\n```\n| a | b |");
    expect(blocks.map((b) => [b.kind, b.words.join(" ")])).toEqual([
      ["heading", "Plan"], ["heading", "Week"], ["text", "First line of a paragraph."],
      ["item", "☐ Record YTV1"], ["item", "☑ Set up OBS"], ["item", "• Edit"],
    ]);
  });
  it("cuts a long dictated paragraph into screen-sized pieces, between sentences, losing no word", () => {
    const sentence = (n: number, k: number) => Array.from({ length: n }, (_, i) => `w${k}.${i}`).join(" ") + ".";
    const para = Array.from({ length: 10 }, (_, k) => sentence(15, k)).join(" ");            // 150 words
    const blocks = readerBlocks("", para);
    expect(blocks.length).toBe(5);
    expect(blocks.every((b) => b.words.length <= SCREEN_WORDS && b.words.at(-1)!.endsWith("."))).toBe(true);
    expect(blocks.flatMap((b) => b.words).join(" ")).toBe(para);
    const long = sentence(100, 0).split(" ");                                                 // one 100-word sentence
    expect(pieces(long).map((p) => p.length)).toEqual([34, 34, 32]);
    expect(pieces(["Short", "one."])).toEqual([["Short", "one."]]);
  });
  it("keeps link text and drops emphasis marks", () => {
    expect(plain("See [the docs](https://x.y) and *this* `now`")).toBe("See the docs and this now");
  });
});

describe("the flow engine", () => {
  const ten = "one two three four five six seven eight nine ten".split(" ");
  it("gives a dense block a little longer", () => {
    expect(density(ten)).toBe(1);
    expect(density("Revenue grew 42% to $1,250,000 across 3 quarters, beating targets.".split(" "))).toBeGreaterThan(1.1);
    expect(blockMs(ten, 240)).toBe(10 * 250 + 1800);
  });
  it("learns his pace when he moves on himself, within bounds", () => {
    const f = startFlow(240, 0);
    expect(step(f, ten, 1_500, "himself").flow.wpm).toBe(Math.round(0.28 * 400 + 0.72 * 240));   // he read 400 wpm
    expect(step(f, ten, 300, "himself").flow.wpm).toBe(240);                                     // a skim teaches nothing
    expect(step(f, ["zz", "reader", "check"], 1_200, "himself").flow.wpm).toBe(240);              // nor does a short title
    expect(step(startFlow(590, 0), Array(100).fill("w"), 9_000, "himself").flow.wpm).toBe(MAX_WPM);
    expect(step(startFlow(130, 0), Array(20).fill("w"), 15_000, "himself").flow.wpm).toBe(130);      // a slow tap never slows it
    expect(step(f, ten, blockMs(ten, 240) - 500, "himself").change).toBe(0);                      // nor a tap after the words all showed
    expect(step(startFlow(125, 0), ten, 1000, "back").flow.wpm).toBe(MIN_WPM);                   // ‹ slows it, down to the floor
  });
  it("quickens by itself once he's in flow, and slows when he goes back", () => {
    let f = startFlow(240, 0);
    const changes: number[] = [];
    for (let i = 0; i < 5; i++) { const r = step(f, ten, blockMs(ten, f.wpm), "itself"); f = r.flow; changes.push(r.change); }
    expect([f.inFlow, f.best, changes]).toEqual([5, 5, [0, 0, 2, 2, 2]]);
    const back = step(f, ten, 1000, "back");
    expect([back.flow.inFlow, back.change]).toEqual([0, -8]);
    expect(step(f, ten, 100, "himself").flow.inFlow).toBe(0);                                     // skipping isn't flow
  });
  it("scores the session as the streamer did, and says the growth", () => {
    let f = startFlow(240, 0);
    for (let i = 0; i < 6; i++) f = step(f, ten, blockMs(ten, f.wpm), "itself").flow;
    const d = debrief({ ...f, words: 300 }, 240, 90_000);
    expect([f.wpm, d.score, d.growth, d.seconds]).toEqual([260, 95, 8, 90]);                      // 45 in time + 35 in flow + 15 pace
    expect(d.tier).toBe("⚡ Pure Ecstasy · Deep Absorption");
    expect(debrief(startFlow(240, 0), null, 1000)).toMatchObject({ growth: null, score: 70, tier: "✦ Steady Equanimity" });
  });
  it("never repeats the breath's phrase, and goes deeper in flow", () => {
    expect(presence(0, "calm detachment", 0.04)).not.toBe("calm detachment");
    expect(presence(5, "", 0)).toBe("pure ecstasy");
    expect(presence(0, "", 0)).toBe("resting in pure awareness");
  });
});
