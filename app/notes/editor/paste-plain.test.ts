import { describe, expect, it } from "vitest";
import { markdownFromPlain } from "./paste-plain";
import { tidyTables } from "./tables";

// Made-up answers in the shape the Gemini app on Android copies them.
const ANSWER = [
  "You have two good offers for Northwind, and only one needs a call.",
  "Why the Short Offer Wins",
  "The path is simple: Brief \\rightarrow Draft \\rightarrow Review, and it costs \\$40 less.",
  "Everything else can wait until Sam answers.",
  " * Less to read: Sam opens it on the phone.",
  " * One clear price: It stays under 5:30 minutes to explain.",
  "   * Setup: One week",
  "   * Each month: The same amount",
  " * Send it before noon",
  "What to do this week:",
  " 1. Write the first page.",
  " 2. Subject line: Keep it under six words.",
  "2. The Plan by Day",
  "| Day | Work |",
  "|---|---|",
  "| Monday | • Draft the offer.",
  "• Ask Sam for the logo. |",
  "| Tuesday | Send it |",
  "Would you like me to write the first page?",
  "",
].join("\n");

const said = (s: string) => (s.replace(/\\[a-z]+/g, "").match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");

describe("markdownFromPlain", () => {
  it("gives an answer copied as plain words its shape back, every word kept", () => {
    const md = markdownFromPlain(tidyTables(ANSWER))!;
    expect(md).toBe([
      "You have two good offers for Northwind, and only one needs a call.",
      "",
      "## Why the Short Offer Wins",
      "",
      "The path is simple: Brief → Draft → Review, and it costs $40 less.",
      "",
      "Everything else can wait until Sam answers.",
      "",
      "- **Less to read:** Sam opens it on the phone.",
      "- **One clear price:** It stays under 5:30 minutes to explain.",
      "  - **Setup:** One week",
      "  - **Each month:** The same amount",
      "- Send it before noon",
      "",
      "**What to do this week:**",
      "",
      "1. Write the first page.",
      "2. **Subject line:** Keep it under six words.",
      "",
      "## 2. The Plan by Day",
      "",
      "| Day | Work |",
      "|---|---|",
      "| Monday | • Draft the offer. • Ask Sam for the logo. |",
      "| Tuesday | Send it |",
      "",
      "Would you like me to write the first page?",
      "",
    ].join("\n"));
    expect(said(md)).toBe(said(ANSWER));
  });

  it("leaves lines that aren't titles as they came: a verse, a numbered list, code", () => {
    const text = [" * One: a", " * Two: b", "I start small", "I finish", "I rest", "1. Eggs", "2. Milk", "npm install", "npm test", "Done"].join("\n");
    expect(markdownFromPlain(text)).toBe([
      "- **One:** a", "- **Two:** b", "", "I start small", "I finish", "I rest", "", "1. Eggs", "2. Milk", "", "npm install", "npm test", "Done",
    ].join("\n"));
  });

  it("touches nothing that doesn't clearly look like such an answer", () => {
    for (const text of [
      "Call Sam", "Eggs\nMilk\nBread", "Plan\n * only one bullet\nThe rest", "Notes\n- a\n- b",
      "## Plan\n * **Offer:** short\n * **Price:** low", "* a\n * b\n * c", "/*\n * Adds two numbers\n * and returns them\n */",
      "| a | b |\n|---|---|\n| 1 | 2 |",
    ]) expect(markdownFromPlain(text)).toBeNull();
  });
});
