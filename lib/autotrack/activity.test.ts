import { describe, expect, it } from "vitest";
import { appName, breakdown, cleanTitle, makeRoom, mergeScreen, outsidePause, scrubScreen, stretches, subtract, tile, toLines, type Activity, type Block } from "./activity";

const T0 = Date.parse("2026-10-13T04:00:00.000Z");
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const win = (from: number, to: number, app = "Code.exe", title = "a.ts - saxi - Visual Studio Code"): Activity =>
  ({ app, title, started_at: at(from), ended_at: at(to) });
const block = (first: number, last: number, title = "x"): Block => ({ first_line: first, last_line: last, title, summary: "", project_id: "", new_project_name: "" });

describe("names", () => {
  it("names programs and strips the program from titles", () => {
    expect(appName("Code.exe")).toBe("VS Code");
    expect(appName("SomeTool.exe")).toBe("SomeTool");
    expect(cleanTitle("Inbox (3) - Gmail - Google Chrome")).toBe("Inbox (3) - Gmail");
    expect(cleanTitle("Docs and 4 more pages - Personal - Microsoft​ Edge")).toBe("Docs");
  });
});

describe("stretches", () => {
  it("splits at a pause of 5 minutes, not at a shorter one", () => {
    const s = stretches([win(0, 10), win(14, 20), win(30, 40)]);
    expect(s.map((x) => [x.start, x.end])).toEqual([[T0, T0 + 20 * 60_000], [T0 + 30 * 60_000, T0 + 40 * 60_000]]);
    expect(s[0].events).toHaveLength(2);
  });
});

describe("subtract", () => {
  it("leaves what his own sessions don't cover, a running one included", () => {
    const span = { start: 0, end: 100 };
    expect(subtract(span, [{ start: 20, end: 30 }, { start: 90, end: Infinity }])).toEqual([{ start: 0, end: 20 }, { start: 30, end: 90 }]);
    expect(subtract(span, [{ start: -5, end: 200 }])).toEqual([]);
  });
});

describe("outsidePause", () => {
  it("keeps nothing from while tracking was paused or off", () => {
    expect(outsidePause(0, 10, null, null)).toEqual({ start: 0, end: 10 });
    expect(outsidePause(0, 10, 5, 60)).toEqual({ start: 0, end: 5 });
    expect(outsidePause(6, 10, 5, 60)).toBeNull();
    expect(outsidePause(50, 70, 5, 60)).toEqual({ start: 60, end: 70 });
    expect(outsidePause(6, 10, 5, Infinity)).toBeNull();
  });
});

describe("scrubScreen", () => {
  it("leaves a current watcher's words as they are", () => {
    const words = "Notes editor: drag list items | markdown-editor.tsx outline.ts · roadmap review / planning notes";
    expect(scrubScreen(words)).toBe(words);
    expect(scrubScreen("")).toBe("");
  });

  it("holds an older watcher's words to today's rules (what two outside audits got through 1.0.2, 2026-11-28)", () => {
    // a part about a secret goes whole
    for (const part of ["Current credential: Tr0ub4dor", "Your recovery phrase is maple river stone", "Visa llll llll llll llll",
      "Pwd: hunter", "Enter code AXKQ to verify", "Visa exp John Doe", "Sign in to your account"]) {
      expect(scrubScreen(`Quarterly planning | ${part} · roadmap`)).toBe("Quarterly planning · roadmap");
    }
    // of the rest, a word with a digit, an @, money or the marks codes are made of goes; so do numbers in words
    expect(scrubScreen("Admin access: BlueSky!92 | Transfer Rs.99.50 to John")).toBe("Admin access: | Transfer to John");
    expect(scrubScreen("Price USD49.99 or EUR85.00 · Age:34 Apt:12B Floor:09 thing")).toBe("Price or · thing");
    expect(scrubScreen("Send to alice@example .com / Total: five thousand rupees")).toBe("Send to .com / Total: rupees");
    expect(scrubScreen("Paid ₹4,000 | " + "x".repeat(25) + " ok")).toBe("Paid | ok");
    expect(scrubScreen("Age:34 | Floor:09")).toBe("");
  });
});

describe("toLines", () => {
  it("joins the same window, drops pass-throughs, and joins again around them", () => {
    const lines = toLines([win(0, 5), win(5, 5.1, "chrome.exe", "x"), win(5.1, 9), win(9, 12, "chrome.exe", "Gmail")]);
    expect(lines.map((l) => [l.app, (l.end - l.start) / 60_000])).toEqual([["Code.exe", 9], ["chrome.exe", 3]]);
  });

  it("carries the screen words the PC read, joined without repeats", () => {
    const lines = toLines([{ ...win(0, 3), screen: "Notes editor drag list" }, { ...win(3, 6), screen: "drag list items outline" }, win(6, 9)]);
    expect(lines).toHaveLength(1);
    expect(lines[0].screen).toBe("Notes editor drag list / items outline");
    expect(mergeScreen(undefined, "a b")).toBe("a b");
    expect(mergeScreen("x".repeat(300), "y")).toHaveLength(240);
  });

  it("keeps the longest lines when there are too many", () => {
    const many = Array.from({ length: 10 }, (_, i) => win(i, i + (i === 3 ? 0.9 : 0.5), "a.exe", `t${i}`));
    expect(toLines(many, 4)).toHaveLength(4);
    expect(toLines(many, 4).some((l) => l.title === "t3")).toBe(true);
  });
});

describe("tile", () => {
  const lines = toLines([win(0, 30), win(30, 50, "chrome.exe", "Docs"), win(50, 52, "slack.exe", "Slack"), win(52, 90)]);
  const span = { start: T0 - 60_000, end: T0 + 91 * 60_000 };

  it("covers the span with no gaps or overlaps, whatever the model said", () => {
    const out = tile([block(3, 4, "c"), block(1, 1, "a"), block(2, 2, "b")], lines, span);
    expect(out[0].start).toBe(span.start);
    expect(out.at(-1)!.end).toBe(span.end);
    for (let i = 1; i < out.length; i++) expect(out[i].start).toBe(out[i - 1].end);
    expect(out.map((b) => b.title)).toEqual(["a", "b", "c"]);
  });

  it("folds a block under 5 minutes into the one before", () => {
    const out = tile([block(1, 2, "a"), block(3, 3, "slack"), block(4, 4, "b")], lines, span);
    expect(out.map((b) => b.title)).toEqual(["a", "b"]);
    expect(out[0].last_line).toBe(3);
  });

  it("gives nothing back for nothing usable", () => {
    expect(tile([], lines, span)).toEqual([]);
  });
});

describe("makeRoom", () => {
  it("drops auto sessions inside his, trims the ones that stick out", () => {
    const auto = [
      { id: "in", started_at: at(10), ended_at: at(20) },
      { id: "left", started_at: at(0), ended_at: at(12) },
      { id: "right", started_at: at(18), ended_at: at(40) },
      { id: "far", started_at: at(50), ended_at: at(60) },
    ];
    const r = makeRoom(auto, T0 + 9 * 60_000, T0 + 25 * 60_000);
    expect(r.remove).toEqual(["in"]);
    expect(r.change).toEqual([{ id: "left", ended_at: at(9) }, { id: "right", started_at: at(25) }]);
  });
});

describe("breakdown", () => {
  it("adds up time per program and per window", () => {
    const b = breakdown([win(0, 10), win(10, 12, "chrome.exe", "Gmail - Google Chrome"), win(12, 20)]);
    expect(b.apps).toEqual([{ app: "VS Code", seconds: 1080 }, { app: "Chrome", seconds: 120 }]);
    expect(b.windows[1]).toEqual({ app: "Chrome", title: "Gmail", seconds: 120 });
  });
});
