import { describe, expect, it } from "vitest";
import { fitDays, mailbox, parseCode } from "./referrals";

describe("referrals", () => {
  it("finds the code in what someone types or pastes", () => {
    expect(parseCode("ab12cd34")).toBe("ab12cd34");
    expect(parseCode("  AB12CD34 ")).toBe("ab12cd34");
    expect(parseCode("https://saxi.me/r/ab12cd34")).toBe("ab12cd34");
    expect(parseCode("saxi.me/r/AB12CD34?x=1")).toBe("ab12cd34");
    expect(parseCode("https://www.saxi.me/?ref=ab12cd34")).toBe("ab12cd34");
    expect(parseCode("Here are 21 days free: https://saxi.me/r/ab12cd34")).toBe("ab12cd34");
    expect(parseCode("ab12cd3")).toBeNull();                      // too short
    expect(parseCode("ab12cd345")).toBeNull();                    // too long
    expect(parseCode("saxi.me/r/ab12cd345")).toBeNull();
    expect(parseCode("zz12cd34")).toBeNull();                     // not a code's letters
    expect(parseCode("")).toBeNull();
  });

  it("knows one mailbox however it's written", () => {
    expect(mailbox("Pat.Smith+saxi@Gmail.com")).toBe(mailbox("patsmith@gmail.com"));
    expect(mailbox("pat.smith@googlemail.com")).toBe(mailbox("patsmith@gmail.com"));
    expect(mailbox("pat+1@example.com")).toBe(mailbox("PAT@example.com"));
    expect(mailbox("pat.smith@example.com")).not.toBe(mailbox("patsmith@example.com"));   // dots matter outside Gmail
    expect(mailbox("pat@example.com")).not.toBe(mailbox("pat@example.org"));
  });

  it("free time stops at a year banked", () => {
    const now = new Date("2026-11-20T10:00:00Z");
    const inDays = (n: number) => now.getTime() / 1000 + n * 86_400;
    expect(fitDays(7, inDays(14), now)).toBe(7);
    expect(fitDays(30, inDays(-3), now)).toBe(30);                 // ended: counts from now
    expect(fitDays(7, inDays(360), now)).toBe(5);
    expect(fitDays(7, inDays(365), now)).toBe(0);
    expect(fitDays(7, inDays(400), now)).toBe(0);
  });
});
