// The small guards the W5 audit added (compliance/security-review-2026-11-21.md): each fails here if it stops holding.
import { describe, expect, it } from "vitest";
import { textUnits } from "@/lib/ai/gemini";
import { parseIcs, TOO_BIG } from "@/lib/calendar/ics";
import { computerLinkedEmail } from "@/lib/email";
import { corrections } from "@/lib/notes/learn";
import { kept, told, Told } from "@/lib/oops";
import { ownAudio } from "@/lib/pipeline/process-entry";
import { isPushEndpoint } from "@/lib/push";
import { withUser } from "@/lib/request-user";
import { fromAnotherSite } from "@/lib/supabase/server";
import { hashIp, ipBlock, UsageCapError } from "@/lib/usage";

const headers = (h: Record<string, string>) => ({ get: (k: string) => h[k] ?? null });

describe("per-address caps", () => {
  it("count a whole IPv6 /64 as one address, however it is written", () => {
    expect(ipBlock("203.0.113.7")).toBe("203.0.113.7");
    expect(ipBlock("::ffff:203.0.113.7")).toBe("::ffff:203.0.113.7");
    expect(ipBlock("2001:db8:12:3400:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:12:3400");
    expect(ipBlock("2001:0DB8:0012:3400::1")).toBe("2001:db8:12:3400");
    expect(ipBlock("2001:db8::1")).toBe("2001:db8:0:0");
    expect(ipBlock("::1")).toBe("0:0:0:0");
    expect(hashIp("2001:db8:12:3400::1")).toBe(hashIp("2001:db8:12:3400:ffff:ffff:ffff:ffff"));
    expect(hashIp("2001:db8:12:3400::1")).not.toBe(hashIp("2001:db8:12:3401::1"));
    expect(hashIp("203.0.113.7")).not.toBe(hashIp("203.0.113.8"));
  });
});

describe("W5 guards", () => {
  it("reminders go to push services only", () => {
    for (const ok of ["https://fcm.googleapis.com/fcm/send/abc", "https://updates.push.services.mozilla.com/wpush/v2/x",
      "https://wns2-par02p.notify.windows.com/w/?token=x", "https://web.push.apple.com/QGx"]) expect(isPushEndpoint(ok)).toBe(true);
    for (const no of ["https://10.0.0.5:8443/x", "https://example.com/push", "http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.io/x",
      "https://evil.io/fcm.googleapis.com", "https://user@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "not a url"]) expect(isPushEndpoint(no)).toBe(false);
  });

  it("another site's script is not the signed-in person; a link or the app itself is", () => {
    expect(fromAnotherSite(headers({ "sec-fetch-site": "same-site", "sec-fetch-mode": "cors" }))).toBe(true);     // www.saxi.me → app.saxi.me
    expect(fromAnotherSite(headers({ "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors" }))).toBe(true);
    expect(fromAnotherSite(headers({ "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" }))).toBe(false); // back from Google, a link in an email
    expect(fromAnotherSite(headers({ "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" }))).toBe(false);
    expect(fromAnotherSite(headers({ "sec-fetch-site": "none", "sec-fetch-mode": "navigate" }))).toBe(false);
    expect(fromAnotherSite(headers({}))).toBe(false);                                                               // an old browser, a tool
  });

  it("a recording is read and deleted only inside its person's folder", () => {
    const me = "11111111-1111-4111-8111-111111111111";
    expect(ownAudio(me, `${me}/a.webm`)).toBe(true);
    expect(ownAudio(me, "22222222-2222-4222-8222-222222222222/a.webm")).toBe(false);
    expect(ownAudio(me, `${me}/../22222222-2222-4222-8222-222222222222/a.webm`)).toBe(false);
    expect(ownAudio(me, `${me}x/a.webm`)).toBe(false);
    expect(ownAudio(me, null)).toBe(false);
  });

  it("learning from an edit skips a text too long to line up", () => {
    const long = Array.from({ length: 3000 }, (_, i) => `w${i}`).join(" ");
    expect(corrections(long, long.replace("w5 ", "five "))).toEqual([]);
    expect(corrections("open get hub now", "open GitHub now")).toEqual(["get hub => GitHub"]);
  });

  it("a calendar with thousands of repeating events is refused, not walked", () => {
    const event = (i: number) => `BEGIN:VEVENT\r\nUID:e${i}\r\nDTSTART:19700101T090000Z\r\nDTEND:19700101T100000Z\r\nRRULE:FREQ=DAILY\r\nSUMMARY:x\r\nEND:VEVENT\r\n`;
    const feed = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${Array.from({ length: 40 }, (_, i) => event(i)).join("")}END:VCALENDAR\r\n`;
    const started = Date.now();
    expect(() => parseIcs(feed, new Date("2026-11-26T00:00:00Z"), new Date("2026-12-27T00:00:00Z"))).toThrow(TOO_BIG);
    expect(Date.now() - started).toBeLessThan(20_000);
  }, 30_000);

  it("a very large prompt counts as several calls", () => {
    expect(textUnits(1_000)).toBe(1);
    expect(textUnits(200_000)).toBe(1);
    expect(textUnits(200_001)).toBe(2);
    expect(textUnits(2_000_000)).toBe(10);
  });

  it("only words written for the person reach them; the owner keeps the full error in his own rows", async () => {
    const db = new Error('duplicate key value violates unique constraint "items_pkey"');
    expect(told(db)).toBe("That didn't go through.");
    expect(told(new Told("That address isn't on the internet"))).toBe("That address isn't on the internet");
    expect(told(new UsageCapError("ai"))).toMatch(/limit reached/);
    expect(await withUser({ id: "u", owner: false }, async () => kept(db, "Retry it."))).toBe("Retry it.");
    expect(await withUser({ id: "u", owner: true }, async () => kept(db))).toMatch(/items_pkey/);
  });

  it("the computer's own name can't carry a link into the email about it", () => {
    const m = computerLinkedEmail("Asha", "Go to https://evil.example/x?y=1 now\nYes or No:");
    expect(m.text).not.toMatch(/https:\/\/evil|evil\.example|\?y=1/);
    expect(m.text).toContain("Hi Asha,");
    expect(computerLinkedEmail("", "Asha's MacBook-Pro (2)").text).toContain("Asha's MacBook-Pro (2)");
  });
});
