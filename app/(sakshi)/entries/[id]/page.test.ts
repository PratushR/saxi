// The review screen as the server renders it, its entry already loaded: there is no browser in these tests.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const card = {
  op: "reschedule_item", item_id: "intro", note_id: "", project_id: "", new_project_name: "", kind: "task", title: "Shoot the clip", text: "",
  due_date: "", occurred_on: "", committed_to: "", why: "", reopen_if: "", confidence: "high", evidence: "", rename: "Shoot the clip",
};
const entry = {
  id: "e1", status: "needs_review", summary: "", entry_day: "2027-02-01", questions: [], ops: [card], applied_ops: [card],
  items: { intro: { title: "Record the intro video", due: null } }, notes: {}, projects: {}, reply: null,
};
let state = 0;                                                 // the page's first state is its entry
vi.mock("react", async (real) => {
  const react = await real<typeof import("react")>();
  return { ...react, use: () => ({ id: "e1" }), useState: (start: unknown) => react.useState(state++ ? start : entry) };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
const { default: EntryPage } = await import("./page");
const words = (now: object) => {
  state = 0;
  Object.assign(entry, now);
  return renderToStaticMarkup(createElement(EntryPage, { params: Promise.resolve({ id: "e1" }) })).replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
};

it("a card that gives an old task new words shows those first, then what it was, and is no move without a day; applied, there is no was", () => {
  expect(words({ ops: [card] })).toContain("|New|Shoot the clip|was “Record the intro video”|");
  expect(words({ ops: [{ ...card, due_date: "2027-02-03" }] })).toContain("|Moved|Shoot the clip|was “Record the intro video”|");
  expect(words({ ops: [{ ...card, rename: undefined }] })).toContain("|Moved|Record the intro video|");
  expect(words({ status: "applied", items: { intro: { title: "Shoot the intro again", due: null } } })).toMatch(/\|New\|Shoot the clip\|(?!was)/);
  const moved = { ...card, rename: undefined, due_date: "2027-02-08" }, items = { intro: { title: "Record the intro video", due: "2027-02-08" } };
  expect(words({ status: "needs_review", ops: [moved], items: { intro: { ...items.intro, due: "2027-02-05" } } })).toMatch(/→ \|?Mon 8 Feb\|? ?\|?\(was Fri 5 Feb\)/);
  expect(words({ status: "applied", applied_ops: [moved], items })).not.toContain("(was");   // its task has the new day by now
});
