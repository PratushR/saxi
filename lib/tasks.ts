// Tasks as the app sees them: Sakshi's items. Lists are projects; "My Tasks" is items with no project.
// Pure and client-safe.
import { isWon, nextPiece, orderOf, type PickRow } from "@/lib/order";
import { dayLabel, daysBetween, localDay, weekStart } from "@/lib/time";

export type Repeat = { every: number; unit: "day" | "week" | "month" | "year" };

export type Task = {
  id: string;
  title: string;
  notes: string | null;
  project_id: string | null;
  parent_id: string | null;
  kind: "task" | "commitment" | "goal";
  committed_to: string | null;
  status: "open" | "done" | "dropped";
  due_date: string | null;
  due_time: string | null;          // "HH:MM:SS" from Postgres
  starred: boolean;
  position: number;
  repeat: Repeat | null;
  times_pushed: number;
  decided_pushes: number;           // times_pushed when he last decided on it (the decision card)
  started_at: string;
  completed_at: string | null;
};

export const TASK_COLUMNS =
  "id, title, notes, project_id, parent_id, kind, committed_to, status, due_date, due_time, starred, position, repeat, times_pushed, decided_pushes, started_at, completed_at";

/** Moved this many times since he last decided on it, a task asks for a decision (BUILD_PLAN "Slips get a decision"). */
export const PUSHES_TO_DECIDE = 3;

/**
 * Needs a decision: an open task whose day has passed, or one moved 3 more times than when he last decided on it
 * (decided_pushes), so a task moved from the decision card doesn't come straight back.
 */
export const needsDecision = (t: Pick<Task, "status" | "due_date" | "times_pushed" | "decided_pushes">, today: string) =>
  t.status === "open" && ((t.due_date !== null && t.due_date < today) || t.times_pushed - (t.decided_pushes ?? 0) >= PUSHES_TO_DECIDE);

/** With an order, a plain task more than this many days past its day steps back to Anytime. A promise keeps asking. */
const DAYS_TO_STEP_BACK = 7;

export type Sort = "mine" | "date";

/** "My order": position, newest first on ties. "Date": due date and time, undated last. */
export function compareTasks(sort: Sort) {
  const mine = (a: Task, b: Task) => a.position - b.position || b.started_at.localeCompare(a.started_at);
  if (sort === "mine") return mine;
  return (a: Task, b: Task) =>
    (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999")
    || (a.due_time ?? "99").localeCompare(b.due_time ?? "99")
    || mine(a, b);
}

/** Open top-level tasks of one list (null = My Tasks), each with its open subtasks. */
export function openTree(tasks: Task[], list: string | null, sort: Sort) {
  const open = tasks.filter((t) => t.status === "open");
  const ids = new Set(open.map((t) => t.id));
  // A subtask whose parent isn't open (done, or in another list) shows as top-level.
  const tops = open.filter((t) => t.project_id === list && (!t.parent_id || !ids.has(t.parent_id))).sort(compareTasks(sort));
  const kids = (id: string) => open.filter((t) => t.parent_id === id).sort(compareTasks("mine"));
  return tops.map((t) => ({ task: t, subtasks: kids(t.id) }));
}

/** Done tasks of a list, most recently completed first. */
export function doneTasks(tasks: Task[], list: string | null): Task[] {
  return tasks
    .filter((t) => t.status === "done" && t.project_id === list)
    .sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? ""));
}

export type Sections = { decide: Task[]; today: Task[]; upcoming: Task[]; anytime: Task[]; doneToday: Task[]; doneThisWeek: number };
/** What putting the order first takes (lib/order.ts): the last 14 days' picks. Null while the switch is off (settings.order_on). */
export type Order = { picks: PickRow[] };

/**
 * All tasks, by when: Needs a decision (needsDecision: its day has passed, or it moved 3 times), Today (the day's picks
 * in their order, then what's due today), Upcoming (dated, soonest first), Anytime (no date, newest first), and what
 * got done. A task moved 3 times keeps its place in Upcoming too. Subtasks live inside their task, unless that task
 * isn't open or the subtask itself is a pick.
 * With an order: until this week's is ticked, Today begins with its row, then the piece of its work that is next (a
 * recording or a publishing; without one its row leads alone). Work in its project never needs a decision: past its day
 * it waits in Anytime, and so does any plain task more than a week past its own (only the view changes: it keeps its
 * day). A promise keeps asking, in that project too, also as that piece, unless it is a pick.
 */
export function sections(tasks: Task[], picks: string[], today: string, order: Order | null = null): Sections {
  const open = tasks.filter((t) => t.status === "open");
  const ids = new Set(open.map((t) => t.id));
  const picked = new Set(picks);
  const tops = open.filter((t) => !picked.has(t.id) && (!t.parent_id || !ids.has(t.parent_id)));
  const byDate = compareTasks("date");
  const done = tasks.filter((t) => t.status === "done" && t.completed_at);
  const doneOn = (t: Task) => localDay(new Date(t.completed_at!));
  const doneToday = done.filter((t) => doneOn(t) === today).sort((a, b) => b.completed_at!.localeCompare(a.completed_at!));

  // Next week's copy comes with the reload after a tick: until then the one just ticked says which project it is.
  const goal = order ? orderOf(open) ?? orderOf(doneToday.map((t): Task => ({ ...t, status: "open" }))) : null;
  const lead = goal && ids.has(goal.id) && !isWon(goal, today) ? goal : null;
  // Today's picks as they are on the screen, so a new pick counts before the reload too.
  const recent = [...(order?.picks ?? []).filter((p) => p.day < today), ...picks.map((item_id, i) => ({ day: today, rank: i + 1, item_id }))];
  const first = [lead, lead && nextPiece(tasks, lead, recent, today)].flatMap((t) => (t ? [t.id] : []));
  const front = [...first, ...picks.filter((id) => !first.includes(id))];
  const rest = tops.filter((t) => !first.includes(t.id));
  const quiet = (t: Task) => goal !== null && t.kind !== "commitment" && (t.project_id === goal.project_id
    || (t.kind === "task" && t.due_date !== null && daysBetween(t.due_date, today) > DAYS_TO_STEP_BACK));
  return {
    decide: rest.filter((t) => needsDecision(t, today) && !quiet(t)).sort(byDate),
    today: [
      ...front.map((id) => open.find((t) => t.id === id)).filter((t): t is Task => !!t),
      ...rest.filter((t) => t.due_date === today).sort(byDate),
    ],
    upcoming: rest.filter((t) => t.due_date !== null && t.due_date > today).sort(byDate),
    anytime: rest.filter((t) => t.due_date === null || (t.due_date < today && quiet(t))).sort(compareTasks("mine")),
    doneToday,
    doneThisWeek: done.filter((t) => doneOn(t) >= weekStart(today)).length,
  };
}

/** A task's steps (subtasks), done and in all; dropped ones don't count. */
export function steps(tasks: Task[], id: string): { done: number; total: number } {
  const kids = tasks.filter((t) => t.parent_id === id && t.status !== "dropped");
  return { done: kids.filter((k) => k.status === "done").length, total: kids.length };
}

/** The due chip: "Today", "Tomorrow 5:30 pm", "Mon 6 Oct"; `past` when an open task's day has gone by. */
export function dueLabel(t: Pick<Task, "due_date" | "due_time">, today: string): { text: string; past: boolean } | null {
  if (!t.due_date) return null;
  const diff = daysBetween(today, t.due_date);
  const day = diff === 1 ? "Tomorrow" : dayLabel(t.due_date, today);
  const time = t.due_time ? ` ${clock(t.due_time)}` : "";
  return { text: day + time, past: diff < 0 };
}

/** "17:30:00" → "5:30 pm". */
export function clock(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

export function repeatLabel(r: Repeat | null): string | null {
  if (!r) return null;
  const unit = { day: "day", week: "week", month: "month", year: "year" }[r.unit];
  return r.every === 1 ? `Every ${unit}` : `Every ${r.every} ${unit}s`;
}
