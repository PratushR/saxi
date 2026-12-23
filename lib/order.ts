// The order: one weekly goal that comes first, on an account that switched it on (settings.order_on). Its row is a goal
// that repeats every week in one project. Ticking it makes next week's by itself (update_task), so a week is won when the
// open one's day lies after it. The step is the one piece of that project's work that is theirs to do next: say its
// points, record it, publish it. Pure and client-safe: Tasks, the tick and the debrief all read the step from here.
import { addDays, dayOfWeek, weekStart } from "@/lib/time";
import type { Task } from "@/lib/tasks";

export type Piece = Pick<Task, "id" | "title" | "notes" | "project_id" | "parent_id" | "kind" | "status" | "due_date" | "repeat" | "started_at">;
export type PickRow = { day: string; rank: number; item_id: string };
export type Step = { id: string; kind: "say" | "record" | "publish"; name: string; words: string; line: string | null };

/** The open weekly goal that has a project; of several, the one due first, and of two on one day always the same one. */
export function orderOf<T extends Piece>(tasks: T[]): T | null {
  return tasks.filter((t) => t.kind === "goal" && t.status === "open" && t.repeat?.unit === "week" && t.project_id && !t.parent_id)
    .sort((a, b) => (a.due_date ?? "").localeCompare(b.due_date ?? "") || a.title.localeCompare(b.title) || a.id.localeCompare(b.id))[0] ?? null;
}

/** All of it is out: they ticked this week's, so the open one belongs to a later week. An unticked old one still counts. */
export const isWon = (order: Pick<Piece, "due_date">, today: string) =>
  order.due_date !== null && order.due_date > addDays(weekStart(today), 6);

/** The next Monday to Friday after a day: Friday's, Saturday's and Sunday's is Monday. */
export function nextWeekday(day: string): string {
  let next = addDays(day, 1);
  while ([0, 6].includes(dayOfWeek(next))) next = addDays(next, 1);
  return next;
}

/** The next weekday that isn't a day off. */
export function nextWorkday(day: string, off: number[]): string {
  let next = nextWeekday(day);
  for (let i = 0; i < 5 && off.includes(dayOfWeek(next)); i++) next = nextWeekday(next);
  return next;
}

// "Record, edit and publish video 2" is a recording; "Edit and publish video 2" is a publishing, for the edit is Claude's.
const RECORD = /^(re-?record|record|shoot|film)(,? (and )?(edit|publish|post|upload|schedule))*\s+/i;
const EDITED = /^((?:re-?)?record|shoot|film)(?:,? (?:and )?(?:edit|publish|post|upload|schedule))+/i;       // the same, to keep only its first verb
const PUBLISH = /^((watch|edit) and )?(publish|post|upload|schedule)\s+/i;

export const isRecording = (title: string) => RECORD.test(title.trim());
export const isPublishing = (title: string) => PUBLISH.test(title.trim());
const NUMBERS = "zero one two three four five six seven eight nine ten".split(" ");
/** Is it theirs to do? Outlines, scripts, edits, reading and the project's other work never are. */
export const isPiece = (title: string) => isRecording(title) || isPublishing(title);

const PLAIN = new Set("the a an and of for to in on with next".split(" "));
const about = (title: string) =>
  (title.trim().replace(RECORD, "").replace(PUBLISH, "").toLowerCase().match(/[\p{L}\d]+/gu) ?? []).filter((w) => !PLAIN.has(w));
/** "Record video 2 off the cuff" and "Edit and publish video 2": most words of the shorter one are in the other. "The next video" is only itself. */
export function sameThing(a: string, b: string): boolean {
  const [x, y] = [about(a), about(b)], least = Math.min(x.length, y.length);
  const digits = (w: string) => (x.length === y.length && NUMBERS.includes(w) ? String(NUMBERS.indexOf(w)) : w);      // "3 shorts", "three shorts"
  return least > 0 && x.filter((w) => y.map(digits).includes(digits(w))).length >= 0.6 * least && (x.join() === "video") === (y.join() === "video");
}

/** Was the first made after the second? Not when both were said in one go: the add box writes the last one first. */
export const younger = (a: Pick<Piece, "started_at">, b: Pick<Piece, "started_at">) => Date.parse(a.started_at) > Date.parse(b.started_at) + 60_000;

const inOrder = <T extends Piece>(tasks: T[], order: Piece) =>
  tasks.filter((t) => t.status === "open" && t.project_id === order.project_id && t.kind !== "goal" && !t.parent_id);

/**
 * The piece they do next, seen from a day: that day's pick; else what waits to be published; else the recording dated for
 * it, the one picked last that is still open, the soonest dated, the oldest. A recording with a later day waits for it
 * while another is free ("I'll do it Monday instead"). Publishing waits for its day, and for its own recording: never
 * for a later one, or "the three shorts" of this week would hold back last week's. A picked step counts for its piece.
 * Null when nothing there is theirs to do. `picks`: the last 14 days'.
 */
export function nextPiece<T extends Piece>(tasks: T[], order: Piece, picks: PickRow[], day: string): T | null {
  const whole = (id: string) => tasks.find((t) => t.id === id)?.parent_id ?? id;
  const recent = picks.filter((p) => p.day <= day).map((p) => ({ ...p, item_id: whole(p.item_id) })).sort((a, b) => b.day.localeCompare(a.day) || a.rank - b.rank);
  const now = recent.filter((p) => p.day === day);
  const own = inOrder(tasks, order);
  const record = own.filter((t) => isRecording(t.title));
  const publish = own.filter((t) => isPublishing(t.title) && ((t.due_date ?? "") <= day || now.some((p) => p.item_id === t.id))
    && !record.some((r) => !younger(r, t) && sameThing(r.title, t.title)));
  const picked = (list: T[], on: PickRow[]) => on.map((p) => list.find((t) => t.id === p.item_id)).find(Boolean);
  const soonest = (list: T[]) => list.sort((a, b) =>
    (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999") || a.started_at.localeCompare(b.started_at) || a.id.localeCompare(b.id))[0];
  const free = record.filter((t) => (t.due_date ?? "") <= day);           // one with a later day waits for it while another is free
  return picked([...record, ...publish], now) ?? soonest(publish) ?? free.find((t) => t.due_date === day) ?? picked(free, recent) ?? soonest(free) ?? soonest(record) ?? null;
}

const LINE_MAX = 120;                                         // longer than this it's a script, not a first line

/**
 * A piece as a step, in words. Details on the task mean it can be recorded as it is (their points, or where the script
 * is); without any, the step is to say the points. It never moves, shrinks or goes away by itself.
 */
export function stepOf(piece: Pick<Piece, "id" | "title" | "notes">): Step {
  // "… on Monday" was true when they said it, not on the day it is read out.
  const title = piece.title.trim().replace(/[.\s]+$/, "").replace(/\s+(on|by) (mon|tues|wednes|thurs|fri|satur|sun)day$/i, "");
  const name = title.replace(RECORD, "");
  const lines = (piece.notes ?? "").split("\n").map((l) => l.replace(/^\s*(?:[-*+•]|\d+[.)])\s*(?:\[[ xX]?\]\s*)?/, "").trim()).filter(Boolean);
  if (isPublishing(title)) {
    return { id: piece.id, kind: "publish", name, words: title.replace(/^edit and (.)/i, (_, c: string) => c.toUpperCase()), line: null };
  }
  if (!lines.length && !/\bscript/i.test(title)) {
    return { id: piece.id, kind: "say", name, words: `Say the points of ${name}`, line: null };
  }
  const first = lines[0] ?? "";
  const points = first !== "" && first.length <= LINE_MAX && !/\bscript|https?:\/\//i.test(first);
  return { id: piece.id, kind: "record", name, words: title.replace(EDITED, "$1"), line: points ? first : null };
}

/** The tasks that debriefs waiting for Apply say are done or dropped. */
export const toldDone = (entries: { extraction: { ops?: { op: string; item_id: string }[] } | null }[]) =>
  new Set(entries.flatMap((e) => (e.extraction?.ops ?? []).filter((o) => o.op === "complete_item" || o.op === "drop_item").map((o) => o.item_id)));

/** The title a piece gets when they say its points before it has a name. */
export const NEXT_VIDEO = "Record the next video";

/**
 * The step of a day. With nothing left to record the next one starts with its points, or a clean list would leave the
 * week without a word. Null when something recorded goes out on the next weekday: its edit is all that is left. When it
 * waits longer, the next video's points are not held up by it.
 */
export function stepOn(tasks: Piece[], order: Piece, picks: PickRow[], day: string): Step | null {
  const piece = nextPiece(tasks, order, picks, day);
  if (piece) return stepOf(piece);
  const soon = inOrder(tasks, order).some((t) => isPublishing(t.title) && (t.due_date ?? "") <= nextWeekday(day));
  return soon ? null : stepOf({ id: "", title: NEXT_VIDEO, notes: null });
}

/** The evening debrief's last question, or null: answered there and then, out loud. Never on an evening they say they are unwell. */
export const askTonight = (step: Step | null, unwell: boolean): string | null =>
  !step || unwell || step.kind !== "say" ? null : `What are the points of ${step.name}? Say them from your head.`;
