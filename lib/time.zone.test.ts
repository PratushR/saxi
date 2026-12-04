// Each user's own time zone (L2): New York, London and Kolkata, including their daylight-saving days, and two users'
// work running side by side without mixing zones.
import { afterEach, describe, expect, it } from "vitest";
import { withUser } from "@/lib/request-user";
import { dayStart, localDay, nowLine, setZoneSource, zone } from "./time";

const as = (tz: string) => setZoneSource(() => tz);
afterEach(() => setZoneSource(() => undefined));

describe("per-user zones", () => {
  const at = new Date("2026-11-10T03:30:00Z");       // 22:30 Nov 9 in New York, 03:30 in London, 09:00 in Kolkata

  it.each([
    ["America/New_York", "2026-11-09"],
    ["Europe/London", "2026-11-09"],                 // before 04:00 still counts as the day before
    ["Asia/Kolkata", "2026-11-10"],
  ])("%s: today is %s", (tz, day) => {
    as(tz);
    expect(localDay(at)).toBe(day);
  });

  it.each([
    ["America/New_York", "2026-11-10", "2026-11-10T09:00:00.000Z"],
    ["Europe/London", "2026-11-10", "2026-11-10T04:00:00.000Z"],
    ["Asia/Kolkata", "2026-11-10", "2026-11-09T22:30:00.000Z"],
    ["America/New_York", "2026-03-08", "2026-03-08T08:00:00.000Z"],   // clocks went forward at 02:00 that morning
    ["Europe/London", "2026-03-29", "2026-03-29T03:00:00.000Z"],      // and here at 01:00 UTC
  ])("%s: %s starts at %s", (tz, day, iso) => {
    as(tz);
    expect(dayStart(day).toISOString()).toBe(iso);
  });

  it("names the zone in the prompts' NOW line", () => {
    as("America/New_York");
    expect(nowLine(at)).toBe("NOW: Monday 2026-11-09 22:30 America/New_York. A day ends at 04:00.");
  });

  it("an unknown zone name counts as the default", () => {
    as("Mars/Olympus");
    expect(localDay(at)).toBe("2026-11-10");                          // Asia/Kolkata
  });

  it("two users' jobs side by side keep their own zones", async () => {
    const { currentUser } = await import("@/lib/request-user");
    setZoneSource(() => currentUser()?.tz);                           // what lib/request-user registers
    const job = (tz: string, ms: number) => withUser({ id: tz, tz }, async () => {
      await new Promise((r) => setTimeout(r, ms));
      return [zone(), localDay(at)];
    });
    const [a, b] = await Promise.all([job("America/New_York", 20), job("Asia/Kolkata", 5)]);
    expect(a).toEqual(["America/New_York", "2026-11-09"]);
    expect(b).toEqual(["Asia/Kolkata", "2026-11-10"]);
  });
});
