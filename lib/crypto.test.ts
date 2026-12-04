import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { seal, unseal } from "./crypto";

describe("seal / unseal", () => {
  beforeAll(() => { process.env.TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("base64"); });

  it("round-trips, with a fresh IV each time", () => {
    const url = "https://calendar.google.com/calendar/ical/x%40gmail.com/private-abc/basic.ics";
    const [a, b] = [seal(url), seal(url)];
    expect(a).not.toBe(b);
    expect(unseal(a)).toBe(url);
    expect(a).not.toContain("calendar.google.com");
  });

  it("refuses a changed value", () => {
    const parts = seal("secret").split(".");
    const body = Buffer.from(parts[3], "base64");
    body[0] ^= 1;
    expect(() => unseal([...parts.slice(0, 3), body.toString("base64")].join("."))).toThrow();
  });

  it("refuses another key's value", () => {
    const sealed = seal("secret");
    const mine = process.env.TOKEN_ENCRYPTION_KEY;
    process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    try { expect(() => unseal(sealed)).toThrow(); } finally { process.env.TOKEN_ENCRYPTION_KEY = mine; }
  });
});
