import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apnsPayload } from "./apns";
import { dueNudges, reviewWeek, type NudgeState, type OrderState } from "./nudges";
import { NEXT_VIDEO, stepOf } from "./order";
import { loadNudgeState, sendNudges, type Settings } from "./tick/nudges";

const push = vi.hoisted(() => ({ sent: [] as { to: string; message: Record<string, unknown> }[], dead: [] as string[] }));
vi.mock("web-push", () => ({ default: {
  setVapidDetails: () => {},
  sendNotification: async (sub: { endpoint: string }, payload: string) => {
    if (push.dead.includes(sub.endpoint)) throw Object.assign(new Error("gone"), { statusCode: 410 });
    push.sent.push({ to: sub.endpoint, message: JSON.parse(payload) });
  },
} }));

const ist = (s: string) => new Date(`${s}+05:30`);
const base = (now: string, more: Partial<NudgeState> = {}): NudgeState => ({
  now: ist(now),
  times: { morning: "08:30:00", evening: "21:30:00", review: { dow: 0, at: "18:00:00" } },
  sent: [], enteredToday: false, lastEntryDay: "2026-10-12",
  picks: 0, dueToday: 0, meetings: 0, promises: [], slipping: [], reviewReady: false,
  ...more,
});
const kinds = (s: NudgeState) => dueNudges(s).map((n) => n.kind);

describe("morning brief (Tue 13 Oct 2026, 08:30)", () => {
  it("says what the day holds, in BUILD_PLAN's words", () => {
    const [n] = dueNudges(base("2026-10-13T08:31:00", { picks: 3, promises: [{ title: "Send demo video", due: "2026-10-15" }] }));
    expect(n).toMatchObject({ kind: "morning", title: "Today: 3 picks, 1 promise due Thursday.", body: "", url: "/time/tasks" });
  });
  it("adds the slip line for a task moved 3 times", () => {
    const [n] = dueNudges(base("2026-10-13T08:45:00", { picks: 1, meetings: 2, slipping: [{ title: "Write launch post", times: 3 }] }));
    expect(n.title).toBe("Today: 1 pick, 2 meetings.");
    expect(n.body).toBe("“Write launch post” moved 3 times. Break it down or drop it?");
  });
  it("doesn't name the task yesterday's message named: the next one in line, or none", () => {
    const [post, bank] = [{ title: "Write launch post", times: 4 }, { title: "Call the bank", times: 3 }];
    const saidYesterday = "“Write launch post” moved 3 times. Break it down or drop it?";
    const brief = (more: Partial<NudgeState>) => dueNudges(base("2026-10-13T08:31:00", { saidYesterday, ...more }))[0];
    expect(brief({ slipping: [post, bank] })).toMatchObject({ title: "Today", body: "“Call the bank” moved 3 times. Break it down or drop it?" });
    expect(brief({ slipping: [post], picks: 1 })).toMatchObject({ title: "Today: 1 pick.", body: "" });
    expect(brief({ slipping: [post] })).toBeUndefined();                  // nothing left to say
  });
  it("stays quiet when nothing is picked, due, promised or slipping", () => expect(kinds(base("2026-10-13T08:31:00"))).toEqual([]));
  it("waits for its time, and gives up 2 hours after it", () => {
    const busy = { picks: 2 };
    expect(kinds(base("2026-10-13T08:29:00", busy))).toEqual([]);
    expect(kinds(base("2026-10-13T10:29:00", busy))).toEqual(["morning"]);
    expect(kinds(base("2026-10-13T10:31:00", busy))).toEqual([]);
  });
  it("goes once a day, and not at all when switched off", () => {
    expect(kinds(base("2026-10-13T09:00:00", { picks: 2, sent: ["morning"] }))).toEqual([]);
    expect(kinds(base("2026-10-13T09:00:00", { picks: 2, times: { morning: null, evening: null, review: null } }))).toEqual([]);
  });
});

describe("evening (21:30)", () => {
  it("asks for 60 seconds on a day with no capture", () => {
    expect(dueNudges(base("2026-10-13T21:31:00"))[0]).toMatchObject({ kind: "evening", title: "60 seconds: what happened today?", url: "/capture" });
  });
  it("stays quiet once he has talked today", () => expect(kinds(base("2026-10-13T21:31:00", { enteredToday: true }))).toEqual([]));
  it("after 2 silent days asks for a catch-up instead, never the backlog", () => {
    expect(dueNudges(base("2026-10-13T21:31:00", { lastEntryDay: "2026-10-11" }))[0].title)
      .toBe("No backlog. Just the 3 biggest things since Sunday.");
    expect(dueNudges(base("2026-10-13T21:31:00", { lastEntryDay: "2026-09-30" }))[0].title)
      .toBe("No backlog. Just the 3 biggest things since last time.");
  });
  it("a time after midnight belongs to the night of the day before", () => {
    const late = base("2026-10-14T00:40:00", { times: { morning: null, evening: "00:30:00", review: null } });
    expect(kinds(late)).toEqual(["evening"]);                              // still Tuesday's local day
  });
});

describe("weekly review (Sunday 18:00)", () => {
  it("goes on Sunday evening once the review is built", () => {
    expect(dueNudges(base("2026-10-18T18:05:00", { reviewReady: true, enteredToday: true }))).toEqual([
      { kind: "review", title: "Your week in 60 seconds is ready.", body: "", url: "/review/week" },
    ]);
  });
  it("waits for the review and for its day", () => {
    expect(kinds(base("2026-10-18T18:05:00", { enteredToday: true }))).toEqual([]);
    expect(kinds(base("2026-10-17T18:05:00", { reviewReady: true, enteredToday: true }))).toEqual([]);
  });
});

describe("disconnect days (his Sunday detox)", () => {
  it("sends no evening nudge on a disconnect day", () => {
    expect(kinds(base("2026-10-18T21:31:00", { lastEntryDay: "2026-10-17", off: [0] }))).toEqual([]);   // Sun 18 Oct
  });
  it("sends no morning message on a disconnect day; the review still goes", () => {
    expect(kinds(base("2026-10-18T08:31:00", { picks: 2, off: [0] }))).toEqual([]);
    expect(kinds(base("2026-10-18T18:05:00", { reviewReady: true, off: [0] }))).toEqual(["review"]);
  });
  it("doesn't count a disconnect day as a silent one", () => {
    // Last capture Sat 17, Sunday off, Monday 19 evening: one ordinary nudge, not a catch-up.
    expect(dueNudges(base("2026-10-19T21:31:00", { lastEntryDay: "2026-10-17", off: [0] }))[0].title).toBe("60 seconds: what happened today?");
    expect(dueNudges(base("2026-10-19T21:31:00", { lastEntryDay: "2026-10-17" }))[0].title).toMatch(/^No backlog/);
  });
});

describe("monthly review (A9)", () => {
  it("goes out on the 1st at the review time once last month's review is built", () => {
    expect(kinds(base("2026-11-01T18:01:00", { enteredToday: true, monthReady: true }))).toContain("month");
    expect(kinds(base("2026-11-02T18:01:00", { enteredToday: true, monthReady: true }))).not.toContain("month");
    expect(kinds(base("2026-11-01T18:01:00", { enteredToday: true, monthReady: false }))).not.toContain("month");
  });
});

// The tick's database, in memory: filters, order and limit do what they say, a session brings its task along when asked,
// and nudges_log takes one row per kind and day. Rows without an owner are u1's. `asked`: every table it was asked for, in order.
type Row = Record<string, unknown>;
function fakeDb(given: Record<string, Row[]>) {
  const tables = structuredClone(given), asked: string[] = [];
  for (const r of Object.values(tables).flat()) r.user_id ??= "u1";
  const from = (table: string) => {
    asked.push(table);
    let rows = (tables[table] ??= []), one = false, error: object | null = null, write = () => {};
    const where = (test: (a: string, b: string) => boolean) => (column: string, b: unknown) => {
      rows = rows.filter((r) => r[column] != null && test(String(r[column]), String(b)));
      return q;
    };
    const q: Row = {
      select: (columns = "") => {
        if (columns.includes("item:items(title)")) rows = rows.map((r) => ({ ...r, item: tables.items.find((i) => i.id === r.item_id) ?? null }));
        return q;
      },
      or: () => q,                                                        // the running session; the days are cut in code
      eq: where((a, b) => a === b), neq: where((a, b) => a !== b), gt: where((a, b) => a > b), gte: where((a, b) => a >= b), lt: where((a, b) => a < b),
      in: (column: string, any: unknown[]) => { rows = rows.filter((r) => any.includes(r[column])); return q; },
      order: (column: string, how = { ascending: true }) => {
        rows = [...rows].sort((a, b) => String(a[column]).localeCompare(String(b[column])) * (how.ascending ? 1 : -1));
        return q;
      },
      limit: (n: number) => { rows = rows.slice(0, n); return q; },
      maybeSingle: () => { one = true; return q; }, single: () => { one = true; return q; },
      insert: (row: Row) => {
        if (tables[table].some((r) => r.user_id === row.user_id && r.kind === row.kind && r.day === row.day)) error = { code: "23505" };
        else tables[table].push(row = { id: tables[table].length + 1, ...row });
        rows = [row];
        return q;
      },
      update: (patch: Row) => { write = () => rows.forEach((r) => Object.assign(r, patch)); return q; },
      delete: () => { write = () => { tables[table] = tables[table].filter((r) => !rows.includes(r)); }; return q; },
      then: (ok: (v: unknown) => unknown) => {
        write();
        return Promise.resolve({ data: error ? null : one ? rows[0] ?? null : rows, count: rows.length, error }).then(ok);
      },
    };
    return q;
  };
  return { db: { from } as unknown as SupabaseClient, tables, asked };
}
const settings: Settings = {
  user_id: "u1", morning_brief_at: "08:30:00", debrief_nudge_at: "21:30:00", weekly_review_dow: 0, weekly_review_at: "18:00:00",
  stale_after_days: 7, audio_retention_days: 30, disconnect_days: [0], order_on: false, tracking_seen_at: null, tracking_paused_until: null,
};

describe("what the tick loads", () => {
  it("knows what went out today, and what yesterday's morning message said", async () => {
    const said = "“Write launch post” moved 3 times. Break it down or drop it?";
    const { db } = fakeDb({ nudges_log: [
      { kind: "morning", day: "2026-10-11", body: "“Call the bank” moved 3 times. Break it down or drop it?", sent: 1 },
      { kind: "morning", day: "2026-10-12", body: said, sent: 2 }, { kind: "evening", day: "2026-10-12", body: "", sent: 1 },
      { kind: "review", day: "2026-10-13", body: "", sent: 1 }, { kind: "evening", day: "2026-10-13", body: "", sent: 1, user_id: "u2" },
    ] });
    expect(await loadNudgeState(db, settings, ist("2026-10-13T08:31:00"))).toMatchObject({ sent: ["review"], saidYesterday: said, off: [0] });
    expect((await loadNudgeState(db, settings, ist("2026-10-14T08:31:00"))).saidYesterday).toBeUndefined();   // none went out the day before
  });
  it("a morning message that reached no device said nothing: the next one may name its task", async () => {
    const lost = { kind: "morning", body: "“Write launch post” moved 3 times. Break it down or drop it?", sent: 0 };
    const { db } = fakeDb({ nudges_log: [{ ...lost, day: "2026-10-12" }, { ...lost, day: "2026-10-13" }] });
    expect(await loadNudgeState(db, settings, ist("2026-10-13T08:31:00"))).toMatchObject({ sent: ["morning"], saidYesterday: undefined });   // today's still counts as sent
  });
});

// ---- An account with an order: made-up stories, in the week of Monday 1 February 2027 ----

const POINTS = "Why your first tool is a calendar";
const RECORD = stepOf({ id: "v4", title: "Record video 4", notes: POINTS });
const SAY = stepOf({ id: "v5", title: "Record video 5", notes: null });
/** What is said at a moment. They sat down at 09:00, and the ordinary messages would have plenty to say. */
const told = (at: string, o: Partial<OrderState> = {}, more: Partial<NudgeState> = {}) => dueNudges(base(`${at}:00`, {
  lastEntryDay: "2027-01-31", picks: 1, slipping: [{ title: "Record video 4", times: 8 }], off: [0], ...more,
  order: { won: false, stepOn: () => RECORD, satAt: ist(`${at.slice(0, 10)}T09:00:00`), onIt: 0, unsaid: false, said: [], ...o },
}));
const words = (n: { title: string; body: string }[]) => n.map((m) => [m.title, m.body].filter(Boolean).join(" "));
const [WED, FRI, MON] = ["2027-02-03", "2027-02-05", "2027-02-08"];

describe("the order's line in the morning", () => {
  it("five mornings without the video: a line each, never the same two days running, never an offer to move or drop it", () => {
    const said: OrderState["said"] = [];
    for (const day of ["01", "02", "03", "04", "05"]) said.push(...told(`2027-02-${day}T09:05`, { said: [...said] }));
    const [a, b, c] = [`Record video 4. It starts: “${POINTS}”`, "First today: record video 4.", `“${POINTS}” That's the first line. Record video 4.`];
    expect(words(said)).toEqual([a, b, c, a, b]);
    const plain = { ...RECORD, line: null };
    expect(words(told(`${WED}T09:05`, { stepOn: () => plain, said: [{ title: "Record video 4.", body: "" }, { title: "First today: record video 4.", body: "" }] })))
      .toEqual(["Before anything else: record video 4."]);
  });
  it("comes when they sit down, at 05:10 or at 14:00, and at most 2 hours late; it goes to the computer and opens the task", () => {
    expect(told(`${WED}T05:15`, { satAt: ist(`${WED}T05:10:00`) })).toMatchObject([{ kind: "morning", to: "computer", url: "/time/tasks?open=v4" }]);
    expect(told(`${WED}T14:05`, { satAt: ist(`${WED}T14:00:00`) })).toHaveLength(1);
    expect(told(`${WED}T16:01`, { satAt: ist(`${WED}T14:00:00`) })).toEqual([]);
    expect(told(`${WED}T08:31`, { satAt: null })).toEqual([]);            // not at the computer yet, whatever the time
  });
  it("with no computer, at their morning time", () => {
    expect(told(`${WED}T08:29`, { satAt: undefined })).toEqual([]);
    expect(told(`${WED}T08:35`, { satAt: undefined })).toHaveLength(1);
    expect(told(`${WED}T10:31`, { satAt: undefined })).toEqual([]);
  });
  it("is silent when it may be finished, when nothing there is theirs, and after it went out", () => {
    expect(told(`${WED}T09:05`, { unsaid: true })).toEqual([]);
    expect(told(`${WED}T09:05`, { stepOn: () => null })).toEqual([]);
    expect(told(`${WED}T09:20`, {}, { sent: ["morning"] })).toEqual([]);
  });
  it("without points it asks for them, and opens the microphone", () =>
    expect(told(`${WED}T09:05`, { stepOn: () => SAY })).toMatchObject([{ title: "Say the points of video 5.", body: "", url: "/capture" }]));
});

describe("the order's line in the evening", () => {
  it("ten silent days: only tomorrow's step, on the phone; no backlog, no question about the silence", () =>
    expect(told(`${WED}T21:35`, {}, { lastEntryDay: "2027-01-24" }))
      .toEqual([{ kind: "evening", title: "Tomorrow: record video 4.", body: "", url: "/time/tasks?open=v4", to: "phone" }]));
  it("is silent after a debrief, after 30 minutes on it, and with nothing of theirs tomorrow", () => {
    expect(told(`${WED}T21:35`, { stepOn: (day) => (day === WED ? RECORD : null) })).toEqual([]);
    expect(told(`${WED}T21:35`, {}, { enteredToday: true })).toEqual([]);
    expect(told(`${WED}T21:35`, { onIt: 200 })).toEqual([]);
    expect(told(`${WED}T21:35`, { onIt: 29 })).toHaveLength(1);
    expect(told(`${WED}T21:50`, {}, { sent: ["evening"] })).toEqual([]);
  });
  it("on a Friday it names Monday, with Monday's step; before a day off, the day after it", () => {
    const stepOn = (day: string) => (day === "2027-02-08" ? RECORD : SAY);
    const first = told(`${FRI}T21:35`, { stepOn });
    expect(words([...first, ...told(`${FRI}T21:35`, { stepOn, said: first })])).toEqual(["Monday: record video 4.", "Ready for Monday: record video 4."]);
    expect(words(told("2027-02-04T21:35", { stepOn }, { off: [0, 5] }))).toEqual(["Monday: record video 4."]);
  });
  it("without points it asks for them there and then", () => {
    const first = told(`${WED}T21:35`, { stepOn: () => SAY });
    expect(first).toMatchObject([{ title: "Say the points of video 5.", body: "Two minutes, now?", url: "/capture" }]);
    expect(words(told("2027-02-04T21:35", { stepOn: () => SAY, said: first }))).toEqual(["Tell me the points of video 5. I'll write them down."]);
  });
});

describe("the order's line, morning and evening", () => {
  const both = (day: string, o: Partial<OrderState> = {}, more: Partial<NudgeState> = {}) => [...told(`${day}T09:05`, o, more), ...told(`${day}T21:35`, o, more)];
  it("goes on speaking when every wording is used, with the one used longest ago", () => {
    const said = [...told(`${WED}T09:05`), { title: "First today: record video 4.", body: "" }, { title: `“${POINTS}”`, body: "That's the first line. Record video 4." },
      { title: "Ready for tomorrow: record video 4.", body: "" }, { title: "Tomorrow: record video 4.", body: "" }];
    expect(words(both(WED, { said }))).toEqual([`Record video 4. It starts: “${POINTS}”`, "Ready for tomorrow: record video 4."]);
  });
  it("is quiet once the week is won, at the weekend and on a disconnect day; the review still goes", () => {
    expect(both(FRI, { won: true })).toEqual([]);                         // everything out on Thursday
    expect([...both("2027-02-06"), ...both("2027-02-07")]).toEqual([]);
    expect(both(WED, {}, { off: [3] })).toEqual([]);
    expect(told("2027-02-07T18:05", { won: true }, { reviewReady: true }).map((n) => n.kind)).toEqual(["review"]);
  });
  it("keeps to the slots that are on", () => {
    const times = (morning: string | null, evening: string | null) => ({ times: { morning, evening, review: null } });
    expect(both(WED, {}, times(null, null))).toEqual([]);
    expect(both(WED, {}, times(null, "21:30:00")).map((n) => n.kind)).toEqual(["evening"]);
    expect(both(WED, {}, times("08:30:00", null)).map((n) => n.kind)).toEqual(["morning"]);
  });
  it("says one thing at a time: sat down at 21:20, the evening's waits for the next tick", () => {
    const late = { satAt: ist(`${WED}T21:20:00`) };
    expect(told(`${WED}T21:30`, late).map((n) => n.kind)).toEqual(["morning"]);
    expect(told(`${WED}T21:45`, late, { sent: ["morning"] }).map((n) => n.kind)).toEqual(["evening"]);
  });
  it("names the next video in whole sentences when it has no name yet, in every wording", () => {
    const next = stepOf({ id: "", title: NEXT_VIDEO, notes: null });
    const all = (time: string, n: number) => {
      const said: OrderState["said"] = [];
      while (said.length < n) said.push(...told(`${WED}T${time}`, { stepOn: () => next, said: [...said] }));
      return words(said);
    };
    expect(all("09:05", 3)).toEqual(["Say the points of the next video.", "First today: say the points of the next video.", "Before anything else: say the points of the next video."]);
    expect(all("21:35", 2)).toEqual(["Say the points of the next video. Two minutes, now?", "Tell me the points of the next video. I'll write them down."]);
  });
  it("leaves a question its mark", () => {
    const odd = stepOf({ id: "x", title: "Record Paris for beginners: where to start?", notes: "the script is in Hive" });
    expect(words(told(`${WED}T09:05`, { stepOn: () => odd, said: [{ title: "Record Paris for beginners: where to start?", body: "" }] })))
      .toEqual(["First today: record Paris for beginners: where to start?"]);
  });
});

describe("the order's line, loaded and sent", () => {
  const [PC, PHONE] = ["https://fcm.googleapis.com/fcm/send/pc", "https://fcm.googleapis.com/fcm/send/phone"];
  const iso = (at: string) => ist(`${at}:00`).toISOString();
  const pat: Settings = { ...settings, order_on: true, tracking_seen_at: iso(`${WED}T08:30`) };
  const goal = { id: "order", title: "1 long video and 3 shorts", kind: "goal", status: "open", repeat: { every: 1, unit: "week" }, project_id: "videos", due_date: FRI, times_pushed: 0, decided_pushes: 0 };
  const video = { id: "v4", title: "Record video 4", kind: "task", status: "open", project_id: "videos", notes: POINTS, started_at: iso("2027-01-20T10:00"), times_pushed: 8, decided_pushes: 0 };
  const shorts = { ...video, id: "s", title: "Record the three shorts", notes: null, started_at: iso("2027-01-25T10:00") };
  const on = (from: string, to: string | null, item_id: string | null = "v4") => ({ project_id: "videos", item_id, started_at: iso(from), ended_at: to && iso(to) });
  const world = (more: Record<string, Row[]> = {}): Record<string, Row[]> => ({
    items: [goal, video], entries: [{ created_at: iso("2027-02-01T21:00"), status: "applied" }],
    push_subscriptions: [{ endpoint: PHONE, device: "Android · Chrome", created_at: "2" }, { endpoint: PC, device: "Windows · Chrome", created_at: "1" }],
    activity: [{ started_at: iso(`${WED}T09:04`), ended_at: iso(`${WED}T21:30`) }, { started_at: iso(`${WED}T09:00`), ended_at: iso(`${WED}T09:04`) }],
    ...more,
  });
  /** What one tick sends at a time of that Wednesday, and to where. */
  const tick = async (time: string, more: Record<string, Row[]> = {}, who = pat, day = WED) => {
    push.sent = [];
    await sendNudges(fakeDb(world(more)).db, who, ist(`${day}T${time}:00`));
    return push.sent.map((p) => `${p.to === PC ? "computer" : "phone"}: ${p.message.title}`);
  };
  /** A whole day without a word from them, at the computer from 09:00: what goes out in the morning and in the evening. */
  const day = async (date: string, more: Record<string, Row[]>) => {
    const all = { activity: [{ started_at: iso(`${date}T09:00`), ended_at: iso(`${date}T09:04`) }], ...more }, who = { ...pat, tracking_seen_at: iso(`${date}T09:04`) };
    return [...await tick("09:05", all, who, date), ...await tick("21:35", all, who, date)];
  };
  beforeEach(() => {
    Object.assign(process.env, { VAPID_SUBJECT: "https://saxi.example", NEXT_PUBLIC_VAPID_PUBLIC_KEY: "public", VAPID_PRIVATE_KEY: "private" });
    push.dead = [];
  });

  it("the morning's goes to the computer and stays on its screen, the evening's to the phone", async () => {
    expect(await tick("09:05")).toEqual(["computer: Record video 4."]);
    expect(push.sent[0].message).toEqual({ title: "Record video 4.", body: `It starts: “${POINTS}”`, url: "/time/tasks?open=v4", tag: "morning", stay: true });
    expect(await tick("11:02")).toEqual([]);                              // 2 hours after the day's first window, not after the latest
    expect(await tick("21:35")).toEqual(["phone: Tomorrow: record video 4."]);
    expect(push.sent[0].message).not.toHaveProperty("stay");
  });
  it("a device that is gone, or was never there: the others have it, the same day", async () => {
    push.dead = [PHONE];                                                  // its row is still there; the push service says 410
    expect(await tick("21:35")).toEqual(["computer: Tomorrow: record video 4."]);
    push.dead = [];
    const only = (device: string, endpoint: string) => ({ push_subscriptions: [{ endpoint, device, created_at: "1" }] });
    expect(await tick("21:35", only("Windows · Chrome", PC))).toHaveLength(1);
    expect(await tick("09:05", only("iPhone · Safari", PHONE))).toHaveLength(1);
    const phones = [PHONE, `${PHONE}2`].map((endpoint) => ({ endpoint, device: "Android · Chrome", created_at: endpoint }));
    expect(await tick("09:05", { push_subscriptions: phones })).toHaveLength(2);   // no computer: every device
  });
  it("two ticks at once send one", async () => {
    const { db, tables } = fakeDb(world());
    push.sent = [];
    await Promise.all([1, 2].map(() => sendNudges(db, pat, ist(`${WED}T09:05:00`))));
    expect(push.sent).toHaveLength(1);
    expect(tables.nudges_log).toMatchObject([{ kind: "morning", day: WED, title: "Record video 4.", sent: 1 }]);
  });
  it("their morning time counts with no computer to go by", async () => {
    const none = { activity: [] }, night = { activity: [{ started_at: iso(`${WED}T00:40`), ended_at: iso(`${WED}T01:20`) }] };
    expect(await tick("08:35", none)).toEqual([]);                        // on, and nobody at it yet
    for (const who of [
      { tracking_paused_until: iso(`${WED}T09:30`) }, { tracking_paused_until: "infinity" },   // paused for an hour; turned off
      { tracking_seen_at: null }, { tracking_seen_at: iso("2027-01-31T08:30") },               // none linked; not seen for 3 days
    ]) expect(await tick("08:35", none, { ...pat, ...who }), JSON.stringify(who)).toHaveLength(1);
    expect(await tick("08:35", none, { ...pat, tracking_paused_until: iso(`${WED}T08:00`) })).toEqual([]);   // that pause is over
    expect(await tick("08:35", night)).toHaveLength(1);                   // they worked past 1 a.m.
    expect(await tick("11:05", { activity: [...night.activity, { started_at: iso(`${WED}T11:00`), ended_at: iso(`${WED}T11:04`) }] })).toEqual([]);
  });
  it("is silent after 30 minutes on it the weekday before, until a word or a tick says how it went", async () => {
    const worked = { time_sessions: [on("2027-02-02T15:00", "2027-02-02T15:40")] };
    expect(await tick("09:05", worked)).toEqual([]);
    expect(await tick("09:05", { ...worked, entries: [{ created_at: iso("2027-02-02T21:00"), status: "applied" }] })).toHaveLength(1);
    expect(await tick("09:05", { ...worked, items: [goal, video, { ...video, id: "v3", status: "done", completed_at: iso("2027-02-02T16:00") }] })).toHaveLength(1);
    expect(await tick("09:05", { ...worked, items: [goal, video, { ...video, id: "v3", status: "done", completed_at: iso("2027-02-02T15:10") }] })).toEqual([]);
    expect(await tick("09:05", { time_sessions: [on("2027-02-02T15:00", "2027-02-02T15:29")] })).toHaveLength(1);
    expect(await tick("09:05", { time_sessions: [{ ...on("2027-02-02T15:00", "2027-02-02T15:40"), project_id: "northwind" }] })).toHaveLength(1);
    const next = { activity: [{ started_at: iso("2027-02-08T09:00"), ended_at: iso("2027-02-08T09:04") }], entries: [], items: [{ ...goal, due_date: "2027-02-12" }, video] };
    const who = { ...pat, tracking_seen_at: iso("2027-02-08T09:04") };
    expect(await tick("09:05", next, who, "2027-02-08")).toHaveLength(1);
    expect(await tick("09:05", { ...next, time_sessions: [on(`${FRI}T15:00`, `${FRI}T15:40`)] }, who, "2027-02-08")).toEqual([]);
    const ticked = (...done: Row[]) => ({ ...worked, items: [goal, video, ...done.map((d, i) => ({ ...video, ...d, id: `x${i}`, status: "done", completed_at: iso(`2027-02-02T16:0${i}`) }))] });
    const outline = { title: "Flesh out the video 5 outline" };
    expect(await tick("09:05", ticked(outline))).toEqual([]);             // says nothing about the recording
    expect(await tick("09:05", ticked({ title: "Record video 3" }, outline))).toHaveLength(1);
    expect(await tick("09:05", ticked(goal, outline))).toHaveLength(1);   // the goal itself: all of it is out
    // The evening counts today's, a timer still running included.
    expect(await tick("21:35", { time_sessions: [on(`${WED}T21:00`, null)] })).toEqual([]);
    expect(await tick("21:35", { time_sessions: [on(`${WED}T21:10`, null)] })).toHaveLength(1);
  });
  it("58 minutes of a course in the same project, or on no task at all, aren't work on the video", async () => {
    const items = [goal, video, { ...video, id: "course", title: "Learn to edit with AI" }];
    for (const task of ["course", null]) {
      expect(await tick("21:35", { items, time_sessions: [on(`${WED}T15:00`, `${WED}T15:58`, task)] })).toEqual(["phone: Tomorrow: record video 4."]);
      expect(await tick("09:05", { items, time_sessions: [on("2027-02-02T15:00", "2027-02-02T15:58", task)] })).toEqual(["computer: Record video 4."]);
    }
  });
  it("everything out on Thursday, after a week that wasn't finished: quiet until Monday", async () => {
    // Last week's goal, ticked on Thursday: its copy is dated after this Sunday (next_due in the migration).
    const items = [{ ...goal, id: "old", status: "done", due_date: "2027-01-29", completed_at: iso("2027-02-04T16:00") }, { ...goal, due_date: "2027-02-12" }, video];
    for (const date of ["2027-02-04", FRI, "2027-02-06", "2027-02-07"]) expect(await day(date, { items }), date).toEqual([]);
    expect(await day(MON, { items })).toEqual(["computer: Record video 4.", "phone: Tomorrow: record video 4."]);
  });
  it("recorded on Thursday, the publishing dated Monday, nothing else on the list: not a word on Friday, the publishing on Monday", async () => {
    const items = [goal, { ...video, id: "v2", title: "Record video 2", status: "done", completed_at: iso("2027-02-04T15:00") }, { ...video, id: "p2", title: "Publish video 2", notes: null, due_date: MON }];
    expect(await day(FRI, { items })).toEqual([]);
    expect(await day(MON, { items })).toEqual(["computer: Publish video 2.", "phone: Tomorrow: publish video 2."]);
  });
  it("what they said last night and haven't applied yet isn't named again: a recording, or all of it out", async () => {
    const waits = (item_id: string) => ({ entries: [{ created_at: iso("2027-02-02T22:30"), status: "needs_review", extraction: { ops: [{ op: "complete_item", item_id }] } }] });
    expect(await day(WED, waits("v4"))).toEqual([]);
    expect(await day(WED, waits("order"))).toEqual([]);
    expect(await day(WED, waits("something else"))).toHaveLength(2);
  });
  it("when one of its reads doesn't answer its line stays out, and so does the usual morning; the week's review still goes", async () => {
    const silent: object = new Proxy({}, { get: (_, k) => (k === "then" ? (ok: (v: unknown) => void) => ok({ data: null, error: { message: "no answer" } }) : () => silent) });
    const { db } = fakeDb(world({ reviews: [{ id: "r", period: "week", period_start: reviewWeek(WED).start }] }));
    const broken = { from: (table: string) => (table === "time_sessions" ? silent : db.from(table)) } as unknown as SupabaseClient;
    push.sent = [];
    for (const time of ["08:35", "09:05", "18:05", "21:35"]) await sendNudges(broken, { ...pat, weekly_review_dow: 3 }, ist(`${WED}T${time}:00`));
    expect([...new Set(push.sent.map((p) => p.message.title))]).toEqual(["Your week in 60 seconds is ready."]);
  });
  it("an empty list on a Monday asks for the next video's points, and opens the microphone", async () => {
    expect(await day(MON, { items: [{ ...goal, due_date: "2027-02-12" }] })).toEqual(["computer: Say the points of the next video.", "phone: Say the points of the next video."]);
    expect(push.sent[0].message).toMatchObject({ body: "Two minutes, now?", url: "/capture" });
  });
  it("an outline picked for today never becomes the line", async () => {
    const outline = { ...video, id: "o", title: "Flesh out the video 4 outline", due_date: WED }, focus = [{ day: WED, rank: 1, item_id: "o" }];
    expect(await day(WED, { focus, items: [goal, outline, video] })).toEqual(["computer: Record video 4.", "phone: Tomorrow: record video 4."]);
    expect(await day(WED, { focus, items: [goal, outline] })).toEqual(["computer: Say the points of the next video.", "phone: Say the points of the next video."]);
  });
  it("follows the picks of the last 14 days, and is quiet once the goal was ticked", async () => {
    const picked = (day: string) => ({ items: [goal, video, shorts], focus: [{ day, rank: 1, item_id: "s" }] });
    expect(await tick("09:05", picked("2027-02-04"))).toEqual(["computer: Record video 4."]);
    expect(await tick("21:35", picked("2027-02-04"))).toEqual(["phone: Say the points of the three shorts."]);
    expect(await tick("09:05", picked("2027-01-21"))).toEqual(["computer: Say the points of the three shorts."]);
    expect(await tick("09:05", picked("2027-01-20"))).toEqual(["computer: Record video 4."]);
    expect(await tick("09:05", { items: [{ ...goal, due_date: "2027-02-12" }, video] })).toEqual([]);
  });
  it("takes the wording that went out longest ago", async () => {
    const log = (day: string, title: string, body = "") => ({ kind: "morning", day, title, body });
    expect(await tick("09:05", { nudges_log: [
      log("2027-02-02", "First today: record video 4."), log("2027-01-29", "Record video 4.", `It starts: “${POINTS}”`), log("2027-02-01", `“${POINTS}”`, "That's the first line. Record video 4."),
    ] })).toEqual(["computer: Record video 4."]);
  });
  it("reads nobody else's rows: the tick's key sees everyone's", async () => {
    const theirs = (r: Row) => ({ ...r, user_id: "u2" }), day = "2027-02-02", worked = on(`${day}T15:00`, `${day}T15:40`);
    expect(await tick("09:05", {
      items: [goal, video, shorts, theirs({ ...goal, project_id: "other", due_date: "2027-02-01" }), theirs({ ...video, id: "x", title: "Record theirs", due_date: WED })],
      focus: [theirs({ day: WED, rank: 1, item_id: "s" })], time_sessions: [theirs(worked)],
      nudges_log: [theirs({ kind: "morning", day, title: "Record video 4.", body: `It starts: “${POINTS}”` })],
      activity: [...world().activity, theirs({ started_at: iso(`${WED}T05:00`), ended_at: iso(`${WED}T05:04`) })],
    })).toEqual(["computer: Record video 4."]);
    expect(await tick("09:05", { time_sessions: [worked], items: [goal, video, theirs({ ...video, id: "x", status: "done", completed_at: iso(`${day}T16:00`) })] })).toEqual([]);
  });
  it("nobody else is asked for anything more, and hears what they heard before", async () => {
    const asked = async (who: Settings, more = {}) => {
      const { db, asked } = fakeDb(world(more));
      return { order: (await loadNudgeState(db, who, ist(`${WED}T08:35:00`))).order, asked };
    };
    const usual = ["nudges_log", "entries", "focus", "items", "calendar_events", "reviews", "reviews"];
    expect(await asked({ ...pat, order_on: false })).toEqual({ order: undefined, asked: usual });
    expect(await asked(pat, { items: [video] })).toEqual({ order: undefined, asked: [...usual, "items"] });   // on, but no weekly goal
    push.sent = [];
    await sendNudges(fakeDb(world()).db, { ...pat, order_on: false }, ist(`${WED}T08:35:00`));
    expect(push.sent.map((p) => p.to)).toEqual([PHONE, PC]);
    expect(push.sent[0].message).toEqual({ title: "Today", body: "“Record video 4” moved 8 times. Break it down or drop it?", url: "/time/tasks", tag: "morning" });
  });

  it("the browser keeps it on the screen until it's closed; every other reminder is shown as before, and the iPhone never hears of it", () => {
    const on: Record<string, (event: object) => void> = {}, showNotification = vi.fn();
    runInNewContext(readFileSync("public/sw.js", "utf8"), { self: { addEventListener: (name: string, run: (event: object) => void) => { on[name] = run; }, registration: { showNotification } } });
    const message = { title: "Record video 4.", body: "", url: "/time/tasks?open=v4", tag: "morning", stay: true };
    for (const { stay, ...rest } of [message, { ...message, stay: undefined }]) on.push({ data: { json: () => ({ ...rest, stay }) }, waitUntil: () => {} });
    expect(showNotification.mock.calls.map(([title, o]) => [title, o.tag, o.requireInteraction]))
      .toEqual([["Record video 4.", "morning", true], ["Record video 4.", "morning", false]]);
    expect(JSON.parse(apnsPayload(message))).toEqual({ aps: { alert: { title: "Record video 4." }, sound: "default" }, url: "/time/tasks?open=v4" });
  });
});
