import { beforeAll, describe, expect, it } from "vitest";
import { weekEmail } from "./email";
import { asTip, dueEmail, unsubscribeOk, unsubscribeUrl, type Feature, type LifeState } from "./lifecycle";

const state = (s: Partial<LifeState>): LifeState => ({ day: 3, sent: [], used: [], review: null, quietDays: 0, ...s });
const ID = "5d23442f-349d-4ddf-ac72-9316b632c251";
const SIX: Feature[] = ["debrief", "reminders", "tasks", "timer", "notes", "watcher"];

describe("which tip is due", () => {
  it("first week: the next feature they don't use yet and haven't been told about", () => {
    expect(dueEmail(state({ day: 1 }))).toMatchObject({ kind: "feature", feature: "debrief", key: "life:feature:debrief" });
    expect(dueEmail(state({ day: 2, sent: ["life:feature:debrief"], used: ["reminders", "tasks"] }))).toMatchObject({ feature: "timer" });
    expect(dueEmail(state({ day: 7, used: SIX }))).toMatchObject({ feature: "timeline" });
  });
  it("nothing on the day they joined, and no features after day 7", () => {
    expect(dueEmail(state({ day: 0 }))).toBeNull();
    expect(dueEmail(state({ day: 8 }))).toBeNull();
  });
  it("the week: only a review that holds something and wasn't opened, once", () => {
    const review = { end: "2026-11-22", opened: false, empty: false };
    expect(dueEmail(state({ day: 20, review }))).toEqual({ kind: "week", key: "life:week:2026-11-22" });
    expect(dueEmail(state({ day: 20, review: { ...review, opened: true } }))).toBeNull();
    expect(dueEmail(state({ day: 20, review: { ...review, empty: true } }))).toBeNull();
    expect(dueEmail(state({ day: 20, review, sent: ["life:week:2026-11-22"] }))).toBeNull();
    expect(dueEmail(state({ day: 3, review }))).toMatchObject({ kind: "feature" });           // a feature goes first
  });
  it("quiet: once, after 7 days without anything, never in the first week", () => {
    expect(dueEmail(state({ day: 30, quietDays: 7 }))).toEqual({ kind: "quiet", key: "life:quiet" });
    expect(dueEmail(state({ day: 30, quietDays: 6 }))).toBeNull();
    expect(dueEmail(state({ day: 9, quietDays: null }))).toMatchObject({ kind: "quiet" });    // never did anything
    expect(dueEmail(state({ day: 30, quietDays: 40, sent: ["life:quiet"] }))).toBeNull();
    expect(dueEmail(state({ day: 7, quietDays: 7, used: SIX, sent: ["life:feature:timeline"] }))).toBeNull();
  });
});

it("the week's email promises picks only when the review has some", () => {
  const mail = (picks: number) => weekEmail("Pat", "the week", "4 done", { wins: 0, moved: 0, decisions: 0, ideas: 0 }, picks).text;
  expect([3, 1, 0].map((n) => /The full review.*/.exec(mail(n))?.[0])).toEqual([
    "The full review is ready, with 3 suggested picks for the week ahead:",
    "The full review is ready, with 1 suggested pick for the week ahead:",
    "The full review is ready:",
  ]);
});

describe("the link that stops them", () => {
  beforeAll(() => { process.env.CRON_SECRET ??= "test-secret"; });
  it("works for the person it was made for and nobody else", () => {
    const url = new URL(unsubscribeUrl(ID));
    const token = url.searchParams.get("t")!;
    expect(url.pathname).toBe("/api/email/unsubscribe");
    expect(unsubscribeOk(ID, token)).toBe(true);
    expect(unsubscribeOk(ID.replace("5d", "6d"), token)).toBe(false);
    expect(unsubscribeOk(ID, token.slice(0, -1) + (token.endsWith("0") ? "1" : "0"))).toBe(false);
    expect(unsubscribeOk(ID, "")).toBe(false);
    expect(unsubscribeOk("not-an-id", token)).toBe(false);
  });
  it("is in the footer and in the headers a mail app reads", () => {
    const m = asTip(ID, { subject: "S", text: "Body" });
    const url = unsubscribeUrl(ID);
    expect(m.text).toBe(`Body\n\nYou're getting this because "Tips and offers by email" is on in your Saxi account. Stop these emails: ${url}`);
    expect(m.headers).toEqual({ "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
  });
});
