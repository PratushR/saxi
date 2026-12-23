import { Children, createElement, isValidElement, type HTMLAttributes, type MouseEvent, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "@/lib/tasks";
import { DecideSheet } from "./decide-sheet";
import { useTasks } from "./use-tasks";

// There is no browser here, so React's state is kept by hand, for one component at a time: enough to tap a button and
// see what it changed.
const react = vi.hoisted(() => {
  type Effect = { on?: unknown[]; stop?: void | (() => void) };
  const cells: unknown[] = [];
  let at = 0, effects: (() => void)[] = [];
  const cell = (first: () => unknown) => { if (!(at in cells)) cells[at] = first(); return at++; };
  return {
    hooks: {
      useState(first: unknown) {
        const k = cell(() => (typeof first === "function" ? first() : first));
        return [cells[k], (next: unknown) => { cells[k] = typeof next === "function" ? next(cells[k]) : next; }];
      },
      useRef: (first: unknown) => cells[cell(() => ({ current: first }))],
      useCallback: (f: unknown) => f,
      useEffect(run: () => void | (() => void), on?: unknown[]) {
        const it = cells[cell(() => ({ on: [NaN] }))] as Effect;
        if (!on || on.some((x, n) => x !== it.on?.[n]) || on.length !== it.on?.length) effects.push(() => { it.stop?.(); it.stop = run(); });
        it.on = on;
      },
    },
    draw<T>(component: () => T): T {
      at = 0;
      const out = component(), due = effects;
      effects = [];
      due.forEach((run) => run());
      return out;
    },
    forget() { cells.length = 0; effects = []; },
  };
});
vi.mock("react", async (original) => ({ ...(await original<object>()), ...react.hooks }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
beforeEach(() => { react.forget(); vi.useFakeTimers({ toFake: ["performance"] }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const task = (id: string, title: string) => ({ id, title, project_id: null, due_date: "2026-10-09", times_pushed: 0, status: "open" }) as Task;
const [invoice, bank] = [task("a", "Send the invoice"), task("b", "Call the bank")];

type El = ReactElement<HTMLAttributes<HTMLElement>>;
const inside = (x: ReactNode) => (isValidElement<{ children?: ReactNode }>(x) ? Children.toArray(x.props.children) : []);
const words = (x: ReactNode): string => (isValidElement(x) ? inside(x).map(words).join("") : String(x));
/** The button with these words and everything around it, outermost first; [] when it isn't there. */
function way(x: ReactNode, label: string): El[] {
  if (!isValidElement(x)) return [];
  if (x.type === "button" && words(x) === label) return [x as El];
  for (const c of inside(x)) { const rest = way(c, label); if (rest.length) return [x as El, ...rest]; }
  return [];
}

/** The decision card over a pile: what it shows, a tap on one of its buttons, and what it saved. */
function card(queue: Task[], onBreakdown: (t: Task) => Promise<string[]> = async () => []) {
  const saved: unknown[] = [], onClose = vi.fn();
  const draw = () => react.draw(() => DecideSheet({
    queue, names: new Map(), today: "2026-10-12", onChange: (t, c) => saved.push([t.id, c]), onAddSteps: (t, s) => saved.push([t.id, s]), onBreakdown, onClose,
  }));
  const tap = (label: string) => {
    const path = way(draw(), label);
    let on = true;
    const e = { stopPropagation: () => { on = false; } } as MouseEvent<HTMLElement>;
    for (const x of path) if (on) x.props.onClickCapture?.(e);
    if (on) path.at(-1)!.props.onClick!(e);
    draw();
  };
  const read = () => vi.advanceTimersByTime(1000);             // time enough to read the card
  return { saved, onClose, tap, read, says: () => words(draw()), button: (label: string) => way(draw(), label).at(-1) };
}

describe("the decision card", () => {
  it("Done comes first and is as wide as the card; the title is read out when it changes", () => {
    const html = renderToStaticMarkup(createElement(DecideSheet, {
      queue: [invoice], names: new Map(), today: "2026-10-12", onChange: () => {}, onAddSteps: () => {}, onBreakdown: async () => [], onClose: () => {},
    }));
    const buttons = [...html.matchAll(/<button[^>]*class="([^"]*)"[^>]*>(?:<svg.*?<\/svg>)?([^<]*)/g)].map(([, look, label]) => ({ label, wide: look.includes("col-span-2") }));
    expect(buttons.map((b) => b.label)).toEqual(["Done", "Do today", "Move…", "Break down", "Drop", "Not now"]);
    expect(buttons.filter((b) => b.wide).map((b) => b.label)).toEqual(["Done"]);
    expect(html).toMatch(/<p aria-live="polite"[^>]*>Send the invoice</);
  });

  it("the last card keeps every button in its place: Done doesn't slide under a thumb on Do today", () => {
    const c = card([invoice, bank]);
    expect(c.button("Move all 2 to Anytime")?.props.className).not.toContain("invisible");
    c.tap("Do today");
    expect(c.button("Move all 1 to Anytime")?.props.className).toContain("invisible");   // there, but only to hold the row
  });

  it("a double tap decides one task: a card that just came up doesn't take the second tap", () => {
    const c = card([invoice, bank]);
    c.tap("Done");
    vi.advanceTimersByTime(300);
    c.tap("Done");
    expect(c.saved).toEqual([["a", { status: "done" }]]);
    c.read();
    c.tap("Done");
    expect(c.saved).toEqual([["a", { status: "done" }], ["b", { status: "done" }]]);
  });

  it("Done and Drop leave an Undo, on the last card with the screen behind it", () => {
    const c = card([invoice, bank]);
    c.tap("Drop");
    expect(c.says()).toContain("Dropped “Send the invoice” · Undo");
    c.read();
    c.tap("Undo");
    c.tap("Done");
    const [allDecided, gone] = c.onClose.mock.calls[0];
    expect([allDecided, gone.text]).toEqual([true, "Done “Call the bank”"]);
    gone.undo();
    expect(c.saved).toEqual([["a", { status: "dropped" }], ["a", { status: "restore" }], ["b", { status: "done" }], ["b", { status: "open" }]]);
  });

  it("a way out that keeps the task open takes the last Undo away, and leaves none on the last card", () => {
    const c = card([invoice, bank, task("c", "Buy a lamp")]);
    c.tap("Done");
    c.read();
    c.tap("Do today");
    expect(c.says()).not.toContain("Undo");
    c.read();
    c.tap("Do today");
    expect(c.onClose).toHaveBeenCalledOnce();
    expect(c.onClose.mock.calls[0][1]).toBeFalsy();
  });

  it("first steps that come back late aren't put on the next card", async () => {
    const answers: ((steps: string[]) => void)[] = [];
    const c = card([invoice, bank], () => new Promise((ok) => answers.push(ok)));
    c.tap("Break down");
    c.tap("Back");
    c.tap("Done");
    c.read();
    c.tap("Break down");
    answers[0](["Find the hours"]);
    await Promise.resolve();
    expect(c.says()).toContain("Thinking of first steps…");
    answers[1](["Look up the number"]);
    await Promise.resolve();
    c.tap("Add 1 step · do it today");
    expect(c.saved.at(-1)).toEqual(["b", ["Look up the number"]]);
  });
});

describe("what Tasks saves", () => {
  const settle = () => new Promise<void>((r) => setTimeout(r, 5));
  /** The hook over a pretend server: every request waits for its answer in `asked`. */
  async function tasks() {
    const asked: { what: string; answer: (status: number, body: unknown) => Promise<void> }[] = [];
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => new Promise<Response>((ok) => {
      asked.push({ what: `${url.replace("/api/tasks", "")} ${init?.body ?? ""}`.trim(), answer: (status, body) => { ok(Response.json(body, { status })); return settle(); } });
    }));
    const now = () => react.draw(useTasks);
    now();
    return { asked, now, list: { tasks: [invoice, bank], lists: [], timer: { running: false, item_id: null } } };
  }

  it("a change that didn't save still says so after the list has come back; a list that loads again takes only its own message away", async () => {
    const { asked, now, list } = await tasks();
    await asked[0].answer(500, { error: "The server is busy" });
    expect(now().error).toBe("Couldn't load your tasks. The server is busy");
    document.dispatchEvent(new Event("visibilitychange"));
    now();
    await asked[1].answer(200, list);
    expect(now().error).toBeNull();
    void now().update(invoice, { status: "done" });
    await settle();
    await asked[2].answer(500, { error: "The server is busy" });
    now();
    await asked[3].answer(200, list);
    expect(now().error).toBe("That change didn't save. The server is busy");
    expect(now().tasks[0].status).toBe("open");
  });

  it("without a connection the change that didn't save is what stays to be read, in plain words", async () => {
    const { asked, now, list } = await tasks();
    await asked[0].answer(200, list);
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    void now().update(invoice, { status: "done" });
    await settle();
    now();                                                       // the reload it asked for, which gets through no better
    await settle();
    expect(now().error).toBe("That change didn't save. No connection right now.");
  });

  it("an answer that was asked for before a tick doesn't bring the task back while the tick is on its way", async () => {
    const { asked, now, list } = await tasks();
    await asked[0].answer(200, list);
    document.dispatchEvent(new Event("visibilitychange"));
    now();
    void now().update(invoice, { status: "done" });
    await settle();
    await asked[1].answer(200, list);
    expect(now().tasks.map((t) => t.status)).toEqual(["done", "open"]);
    await asked[2].answer(200, { task: { ...invoice, status: "done" } });
    now();
    await asked[3].answer(200, { ...list, tasks: [{ ...invoice, title: "Send it" }, bank] });
    expect(now().tasks[0].title).toBe("Send it");                // the change has landed: the server's word counts again
  });

  it("an Undo waits for its tick to arrive, so the last tap wins; another task doesn't wait", async () => {
    const { asked, now, list } = await tasks();
    await asked[0].answer(200, list);
    void now().update(invoice, { status: "done" });
    void now().update(invoice, { status: "open" });
    void now().update(bank, { status: "done" });
    await settle();
    expect(asked.slice(1).map((a) => a.what)).toEqual(['/a {"status":"done"}', '/b {"status":"done"}']);
    await asked[1].answer(200, { task: { ...invoice, status: "done" } });
    expect(asked[3].what).toBe('/a {"status":"open"}');
    expect(now().tasks[0].status).toBe("open");                  // the tick's own answer is old news by now
  });
});
