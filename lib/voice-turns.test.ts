import { describe, expect, it } from "vitest";
import { playNow, takeTurn } from "./voice-turns";

class Fake extends EventTarget {
  playing = false;
  play() { this.playing = true; return Promise.resolve(); }
  pause() { if (!this.playing) return; this.playing = false; this.dispatchEvent(new Event("pause")); }
  end() { this.playing = false; this.dispatchEvent(new Event("pause")); this.dispatchEvent(new Event("ended")); }
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("voice turns", () => {
  it("plays the second voice only after the first ends, in the order the turns were taken", async () => {
    const answer = new Fake(), questions = new Fake();
    const t1 = takeTurn(), t2 = takeTurn();
    void t2.play(questions);            // the questions' voice arrives first
    await tick();
    expect(questions.playing).toBe(false);
    void t1.play(answer);
    await tick();
    expect(answer.playing).toBe(true);
    expect(questions.playing).toBe(false);
    answer.end();
    await tick();
    expect(questions.playing).toBe(true);
    questions.end();
  });

  it("a turn given up lets the next one play", async () => {
    const next = new Fake();
    const t1 = takeTurn(), t2 = takeTurn();
    void t2.play(next);
    t1.cancel();
    await tick();
    expect(next.playing).toBe(true);
    next.end();
  });

  it("a tap stops whatever is playing", async () => {
    const a = new Fake(), b = new Fake();
    await playNow(a);
    await playNow(b);
    expect(a.playing).toBe(false);
    expect(b.playing).toBe(true);
    b.end();
  });
});
