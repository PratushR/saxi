import { afterEach, expect, it, vi } from "vitest";
import { featureEmail, inviteEmail, storesEmail, watcherEmail, watcherLinkEmail, welcomeEmail } from "./email";

const stores = vi.hoisted(() => ({ on: true }));
vi.mock("@/lib/stores", async (original) => ({ ...(await original<typeof import("@/lib/stores")>()), get STORE_APPS() { return stores.on; } }));
afterEach(() => { stores.on = true; });

const aboutThePhone = () => [welcomeEmail("Sam"), inviteEmail("Sam"), featureEmail("reminders", "Sam")];

it("the emails that said how to add Saxi to the home screen lead to the app", () => {
  for (const m of aboutThePhone()) {
    expect(m.text, m.subject).toContain("https://www.saxi.me/app\n");
    expect(m.text, m.subject).not.toMatch(/home screen/i);
  }
});

it("a self-hosted copy has no app in the stores: its emails keep the home screen", () => {
  stores.on = false;
  for (const m of aboutThePhone()) {
    expect(m.text, m.subject).toMatch(/home screen/i);
    expect(m.text, m.subject).not.toContain("www.saxi.me/app");
  }
});

it("the announcement: where the app is, the same way in, the old icon only after a look inside, reminders on again", () => {
  const steps = ["https://www.saxi.me/app\n", "the same way as now", "Check that your notes and tasks are there", "delete that old icon", "turn them on in the app"];
  const at = steps.map((s) => storesEmail("Sam").text.indexOf(s));
  expect(at).toEqual([...at].sort((a, b) => a - b));
  expect(at).not.toContain(-1);
});

it("the new words follow the copy rules, and nothing stands after the signature (tools/announce.ts adds a tip's last line)", () => {
  for (const m of [...aboutThePhone(), watcherLinkEmail("Sam"), storesEmail("Sam"), watcherEmail("Sam")]) {
    expect(`${m.subject}\n${m.text}`, m.subject).not.toMatch(/overdue|failed|missed|streak|!/i);
    expect(m.text.endsWith("\n\nPratush\nSaxi"), m.subject).toBe(true);
  }
});
