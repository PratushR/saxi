import { describe, expect, it } from "vitest";
import { Action, receiptEvent, receipts, type BoardConfig } from "./trello";

const ME = "me1";
const DONE = "list-published";
const act = (id: string, data: object, who = ME, date = "2026-10-12T16:30:00.000Z") =>
  Action.parse({ id, type: "updateCard", date, idMemberCreator: who, data });

const actions = [
  act("a1", { card: { id: "c1", name: "Publish GEFN batch two" }, listBefore: { id: "doing" }, listAfter: { id: DONE, name: "Published" }, old: { idList: "doing" } }),
  act("a2", { card: { id: "c2", name: "Someone else's card" }, listAfter: { id: DONE } }, "other"),
  act("a3", { card: { id: "c3", name: "Moved to Doing" }, listAfter: { id: "doing" } }),
  act("a4", { card: { id: "c4", name: "Record podcast", dueComplete: true }, old: { dueComplete: false } }),
  act("a5", { card: { id: "c5", name: "Renamed card" }, old: { name: "Old name" } }),
  act("a6", { card: { id: "c6", name: "Unticked", dueComplete: false }, old: { dueComplete: true } }),
];

describe("Trello receipts", () => {
  it("keeps his moves into a done list and cards he marked complete", () => {
    expect(receipts(actions, ME, [DONE]).map((a) => a.id)).toEqual(["a1", "a4"]);
  });
  it("nothing counts until a list is picked as done", () => {
    expect(receipts(actions, ME, []).map((a) => a.id)).toEqual(["a4"]);
  });
  it("becomes a 'done' event keyed by the action id, on the local day", () => {
    const board: BoardConfig = { id: "b1", name: "Content board", done_lists: [DONE], project_id: "p1" };
    expect(receiptEvent(actions[0], board)).toEqual({
      occurred_on: "2026-10-12", occurred_at: "2026-10-12T16:30:00.000Z", type: "done", text: "Publish GEFN batch two",
      project_id: "p1", source: "trello", external_ref: "a1", meta: { board: "Content board", list: "Published", card: "c1" },
    });
    // 01:00 IST still counts for the day before (a day ends at 04:00).
    expect(receiptEvent(act("late", { card: { id: "c9", name: "Late" }, listAfter: { id: DONE } }, ME, "2026-10-12T19:30:00.000Z"), board).occurred_on)
      .toBe("2026-10-12");
  });
});
