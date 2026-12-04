import { describe, expect, it } from "vitest";
import { withUser } from "@/lib/request-user";
import { nightDue } from "./run";

// A night is due from 03:00 to 09:00 in the user's own zone, and it's the Saxi day that 03:00 closes.
const due = (tz: string, iso: string) => withUser({ tz }, async () => nightDue(new Date(iso)));

describe("nightDue", () => {
  it("is the day just ended, from 03:00 to 09:00 their time", async () => {
    expect(await due("Europe/London", "2026-11-15T02:59:00Z")).toBe(null);
    expect(await due("Europe/London", "2026-11-15T03:00:00Z")).toBe("2026-11-14");
    expect(await due("Europe/London", "2026-11-15T03:59:00Z")).toBe("2026-11-14");   // still Saturday in Saxi
    expect(await due("Europe/London", "2026-11-15T08:59:00Z")).toBe("2026-11-14");   // Sunday morning, a late tick
    expect(await due("Europe/London", "2026-11-15T09:00:00Z")).toBe(null);
    expect(await due("Europe/London", "2026-11-15T23:00:00Z")).toBe(null);
  });
  it("follows each user's zone", async () => {
    expect(await due("Asia/Kolkata", "2026-11-14T21:30:00Z")).toBe("2026-11-14");    // 03:00 Sunday in Kolkata
    expect(await due("America/New_York", "2026-11-14T21:30:00Z")).toBe(null);        // 16:30 Saturday in New York
    expect(await due("America/New_York", "2026-11-15T08:30:00Z")).toBe("2026-11-14");
  });
});
