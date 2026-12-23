// The order in a debrief (its rules: lib/order.ts): what the model is told about it, and what plain code makes sure of
// afterwards. Only for an account that switched it on; for everyone else only pickText does anything here.
import type { SupabaseClient } from "@supabase/supabase-js";
import { askTonight, isPiece, isPublishing, isRecording, isWon, NEXT_VIDEO, nextPiece, nextWeekday, nextWorkday, orderOf, sameThing, stepOf, stepOn, toldDone, younger, type PickRow, type Piece } from "@/lib/order";
import { addDays, dayOfWeek, dayStart, localDay, onDayAt, weekday } from "@/lib/time";
import type { EntryKind, ExtractionContext, OrderPiece } from "./context";
import type { Extraction, Op } from "./schema";

type Order = NonNullable<ExtractionContext["order"]>;
export type LoadedOrder = { goal: Piece; tasks: Piece[]; picks: PickRow[]; done?: Pick<Piece, "title" | "project_id" | "started_at">[]; asked?: boolean; off?: number[] };

/** When a day's evening begins: at 17:00, on a Saturday or Sunday with the day itself. */
const eveningOf = (day: string) => ([0, 6].includes(dayOfWeek(day)) ? dayStart(day) : onDayAt(day, "17:00"));

/**
 * The order with what its next piece is worked out from: the open tasks and the picks of the last 14 days (as Tasks and
 * the messages take them) up to the next weekday. `done`: what they ticked since the last debrief. `asked`: a recording earlier this evening has asked for points, or
 * holds the card that all of it is out; when that can't be read, none has. Null without an order, and when any of the
 * rest can't be read: no debrief and no answer ever waits for it.
 */
export async function loadOrder(db: SupabaseClient, userId: string, now: Date): Promise<LoadedOrder | null> {
  try {
    const on = await db.from("settings").select("order_on, disconnect_days").eq("user_id", userId).maybeSingle();
    if (on.error) throw on.error;
    if (!on.data?.order_on) return null;
    const today = localDay(now), off: number[] = on.data.disconnect_days ?? [];
    const [items, picks, ticks, before, last, waiting] = await Promise.all([
      db.from("items").select("id, title, notes, project_id, parent_id, kind, status, due_date, repeat, started_at")
        .eq("user_id", userId).eq("status", "open"),
      db.from("focus").select("day, rank, item_id").eq("user_id", userId).gte("day", addDays(today, -13)).lte("day", nextWorkday(today, off)),
      db.from("events").select("created_at, item:items(title, project_id, status, started_at)").eq("user_id", userId).eq("type", "done").neq("source", "debrief")
        .gte("created_at", dayStart(addDays(today, -6)).toISOString()).lt("created_at", now.toISOString()),
      db.from("entries").select("transcript, extraction").eq("user_id", userId)
        .gte("created_at", eveningOf(today).toISOString()).lt("created_at", now.toISOString()),   // never this recording itself
      db.from("entries").select("created_at").eq("user_id", userId).neq("kind", "quick").in("status", ["applied", "needs_review"]).lt("created_at", now.toISOString())
        .order("created_at", { ascending: false }).limit(1).maybeSingle(),
      db.from("entries").select("extraction").eq("user_id", userId).eq("status", "needs_review").gte("created_at", dayStart(addDays(today, -6)).toISOString()).lt("created_at", now.toISOString()),
    ]);
    if (items.error) throw items.error;
    if (picks.error) throw picks.error;
    if (ticks.error) throw ticks.error;
    if (last.error) throw last.error;
    type Ticked = Pick<Piece, "title" | "project_id" | "started_at" | "status"> | null;
    const done = (ticks.data ?? []).filter((e) => !last.data || e.created_at > last.data.created_at).map((e) => e.item as unknown as Ticked)
      .filter((t): t is NonNullable<Ticked> => t?.status === "done");
    const all = items.data as Piece[], told = toldDone(waiting.data ?? []);
    const goal = orderOf(all);
    const tasks = all.filter((t) => t === goal || !told.has(t.id));   // said in a debrief that still waits for Apply
    // Still open, the question is among a recording's questions; answered, it is in the transcript.
    const asked = (before.data ?? []).some((e) => askedIn(e.transcript ?? "") || e.extraction?.questions?.some((q: string) => q.includes(ASKED))
      || e.extraction?.ops?.some((o: Op) => o.item_id === goal?.id));
    return goal && { goal, tasks, picks: picks.data as PickRow[], done, asked, off };
  } catch (e) {
    console.error("the order couldn't be read:", (e as { message?: string } | null)?.message ?? e);
    return null;
  }
}

/** The order as a debrief needs it, from the moment they talk. `project`: its name while it is active; without one the model couldn't use its id. */
export function orderContext({ goal, tasks, picks, done = [], asked, off = [] }: LoadedOrder, project: string | undefined, now: Date): Order | undefined {
  if (!project || !goal.project_id) return undefined;
  const today = localDay(now);
  const evening = now >= eveningOf(today);
  const day = evening ? nextWorkday(today, off) : today;
  const won = isWon(goal, today);                             // on its Friday, Saturday and Sunday too, when `day` is already in the next week
  const pieces: OrderPiece[] = [];
  // Each piece in turn. A recording takes its publishing along: what they record tonight isn't there to publish tomorrow.
  for (let left = won ? [] : tasks, next; (next = nextPiece(left, goal, picks, day)); left = left.filter((t) => t !== next && !(publishes(t.title, next!.title) && !younger(next!, t)))) {
    pieces.push({ id: next.id, title: next.title, ready: stepOf(next).kind !== "say" });
  }
  const picked = picks.filter((p) => p.day === day && tasks.some((t) => t.id === p.item_id)).map((p) => p.item_id);
  const own = done.filter((t) => t.project_id === goal.project_id);
  const recorded = own.filter((r) => isRecording(r.title) && !own.some((t) => publishes(t.title, r.title) && !younger(r, t))).map((t) => t.title);
  const others = tasks.filter((t) => [...tasks, ...own].some((r) => publishes(t.title, r.title) && younger(r, t))).map((t) => t.id);
  const late = dayOfWeek(today) === 1 && (goal.due_date ?? today) < today;
  return {
    id: goal.id, title: goal.title, project, project_id: goal.project_id, piece: pieces[0] ?? null, rest: pieces.slice(1),
    empty: !won && stepOn(tasks, goal, picks, day)?.id === "", won, asked, day, evening, picked, recorded, others, late,
  };
}

/** Is the first the publishing of what the second records? */
const publishes = (title: string, recording: string) => isPublishing(title) && isRecording(recording) && sameThing(title, recording);

// A quick capture is one thought and a review picks its own week: neither gets the pick or the question.
const DEBRIEFS: EntryKind[] = ["debrief", "plan", "catch_up"];

/** The one line about the order in the debrief's message. */
export function orderLine(o: Order, kind: EntryKind): string {
  const named = (p: OrderPiece) =>
    `${JSON.stringify(p.title)} (item_id ${p.id}; ${p.ready ? "ready" : "its points aren't said yet"})`;
  const [after] = o.rest ?? [];
  return [
    `THE ORDER, which comes before all their other work: ${JSON.stringify(o.title)}, every week, in the project ${JSON.stringify(o.project)} (project_id ${o.project_id}).`,
    "In that project their part is only to say the points of a piece, to record it and to publish it. The outline, the script and the edit are Claude's work: never a task or a pick for those, even when they say it is next, and never one that sends them to read, review or prepare.",
    "Never ask whether work in that project should move, get smaller or be dropped, and never propose it: only they can say so.",
    o.piece && `The next piece is ${named(o.piece)}.`,
    o.piece && DEBRIEFS.includes(kind) && `Add plan_today with its item_id and occurred_on ${o.day} (${weekday(o.day)}): the first pick, on top of up to 3 they name themselves. Not when they plan another piece of that project for that day (one piece only), say it won't be that day, or only ask you something.${after ? ` When this debrief finishes it, do that with ${named(after)} instead.` : ""}`,
    o.empty && DEBRIEFS.includes(kind) && `No piece is planned yet. The next video they name becomes create_item "Record <its name>" in that project, with a plan_today of that title for ${o.day} (${weekday(o.day)}) unless they give it another day. When they say only its points, name it after them; never ask for its name.`,
    `When they say the points of a piece, put them in the text of its plan_today for ${o.day}, one point per line, in their own words, and into no note. Never ask for the points yourself.`,
    'When they say its script exists, that text is "Script: <where it is, in their words>". Otherwise text is "".',
    'When they name the next piece of work in that project, its task is "Record …" or "Publish …".',
    "When they have recorded a piece, its publishing gets a day by itself, after Claude's edit: no task, date or pick for that unless they name the day.",
    !o.won && `When, and only when, they say that all of this week's is out, every piece of it published, add complete_item with item_id ${o.id} and no plan_today in that project. No other card may ever carry that id.`,
  ].filter(Boolean).join(" ");
}

/** Which cards are about the order's project: an open task by its project, any other by the card's own or its create_item's. */
const inOrder = (ctx: ExtractionContext, ops: Op[]) => (o: Op): boolean => {
  const { order } = ctx;
  if (!order) return false;
  const item = ctx.openItems.find((i) => i.id === o.item_id);
  if (item) return item.project === order.project;           // else it is new, or an old one that the same-work pass brought back
  return o.project_id === order.project_id
    || (o.op === "plan_today" && ops.some((c) => c.op === "create_item" && c.title === o.title && c.project_id === order.project_id));
};

/**
 * Applying a pick puts its text into the task's details (their points). Only the order's work has any: on every other
 * pick text and why go, and words that stood in for a missing title become the title.
 */
export function pickText(ops: Op[], ctx: ExtractionContext): Op[] {
  const own = inOrder(ctx, ops);
  return ops.map((o) => (o.op !== "plan_today" || own(o) ? o : { ...o, title: o.item_id || o.title.trim() ? o.title : o.text, text: "", why: "" }));
}

/** The evening's question for a piece without points, by its title. */
const pointsOf = (title: string) => askTonight(stepOf({ id: "", title, notes: null }), false);
// How that question begins, whatever the piece. (The words beside it only so that no change to lib/order.ts can break this import.)
const ASKED = (pointsOf("Record |") ?? "What are the points of |").split("|")[0];
/** Was it asked and answered in a transcript, in any round? */
const askedIn = (transcript: string) => transcript.split("\n").some((l) => l.startsWith("Saxi asked: ") && l.includes(ASKED));

const LATER = /\b(?:mov(?:e|ed|ing)|reschedul\w*|postpon\w*|push(?:ed|ing)?|shift\w*|delay\w*|defer\w*|put (?:it |that |them )?off|hold off|wait|drop(?:ped|ping)?|skip\w*|cancel\w*|let (?:it |that |them )?go|shorten\w*|shorter|smaller|shrink\w*|cut (?:\w+ )*(?:down|short|back)|trim\w*|split|break (?:\w+ )*(?:down|up|into)|instead|later|leave (?:it|that|them)|still (?:want|plan|on)|next week|(?:another|other|different|new|which|what) (?:day|date|time|week)|when (?:will|would|should|do|can|could|are))\b/i;
// Words that don't tell one piece of work from another; the verbs count as anyone's (a client's video is recorded too).
const PLAIN = new Set("the and for with from into onto your you them they that this these those any anything some other others everything each either rest all both one two three four five six seven eight nine ten long new next last first more most still just only also about after before until since because now then than instead later today tomorrow tonight week weekend month day date time monday tuesday wednesday thursday friday saturday sunday should would could can will want like need have has had are was were does did when what which where how move moved moving push pushed drop dropped reschedule shift skip keep stay set get let put work task piece not yet".split(" "));
const VERBS = "record shoot film publish post upload schedule make watch say finish start";
const words = (s: string) => new Set((s.toLowerCase().match(/\p{L}+/gu) ?? []).filter((w) => w.length > 2 && !PLAIN.has(w)).map((w) => w.replace(/(?:ing|ed|s)$/, "")));

/**
 * Does a question offer to move, shorten or drop the order's work? It does when it names a piece of it, has a word that
 * only the order's work has, or a shared one and nothing that only other work has. A reason ("since today went to
 * Northwind, …") isn't what it's about.
 */
function offersLater(q: string, names: string[], ours: Set<string>, others: Set<string>): boolean {
  if (!LATER.test(q)) return false;
  const clause = q.split(/\b(?=(?:should|shall|would|could|can|do|does|did|want)\b)/i).filter((c) => LATER.test(c)).join(" ")
    .replace(/\b(?:since|because|given|now that)\b[^]*/i, "");
  const text = words(clause).size ? clause : q;
  const about = [...words(text)];
  const mine = about.filter((w) => ours.has(w));
  return names.some((n) => text.toLowerCase().includes(n)) || mine.some((w) => !others.has(w)) || (mine.length > 0 && !about.some((w) => others.has(w) && !ours.has(w)));
}

// Unwell: ill, dizzy, brain fog or fatigue, nausea, or exhausted (they, not their credits). Tired or scattered is an ordinary evening.
const ILL = /\b(?:i|feel|feeling|felt|fell|falling|got|been|being)\b(?:\W+\w+){0,2}?\W+(?:sick(?! of)|ill|unwell)\b|\b(?:fever|flu|migraine|headache|food poisoning|throwing up|under the weather|dizzy|dizziness|nausea|nauseous|nauseated)\b|\bbrain\W*(?:\w+\W+){0,2}?(?:fog|foggy|fatigued?)\b|\bexhausted\b(?<!\b(?:credits?|quota|limits?|tokens?|usage|budget|balance|battery|storage)\W+(?:\w+\W+){0,3}exhausted)(?!\W+(?:the|my|our|all|every|its)\b)|(?:\bnot|n['’]t)\s+(?:been\s+)?feel(?:ing)?\s+(?:\w+\s+)?well\b|\bi\b[^.?!]{0,12}(?:\bnot|n['’]t)\s+(?:been\s+)?feel(?:ing)?\s+(?:\w+\s+)?good\b(?! about)/i;
// "Not tonight", "I don't know yet": an answer that holds no points.
const DECLINED = /^\W*(?:(?:um+|uh+|hmm+|well|oh|sorry|saxi|honestly|i|m|am|really|just|actually)\W+)*(?:no|nope|nah|not|skip|pass|later|tomorrow|nothing|none|don['’]?t|can['’]?t|won['’]?t|haven['’]?t|tired|leave)\b/i;
const declined = (said: string) => DECLINED.test(said) && said.trim().split(/\s+/).length <= 20;

/** Only the words of a text, for comparing. */
const plain = (s: string) => (s.toLowerCase().match(/[\p{L}\d]+/gu) ?? []).join(" ");

/** A card made here, for a task by its id or, for a new one, by its title. */
const card = (o: Partial<Op> & Pick<Op, "op" | "title">): Op => ({
  item_id: "", note_id: "", project_id: "", new_project_name: "", kind: "none", text: "", due_date: "", occurred_on: "", committed_to: "", why: "", reopen_if: "", confidence: "high", evidence: "", ...o,
});

/** What of an answer no other card took up: a sentence that became a task or a receipt isn't a point. (In a note it doesn't count: points don't belong there.) */
function leftOver(said: string, ops: Op[]): string {
  const bag = (s: string) => new Set(plain(s).split(" "));
  const taken = ops.filter((o) => !["plan_today", "create_note", "append_to_note"].includes(o.op)).map((o) => [...bag(o.evidence)]).filter((e) => e.length > 2);
  const sentences = said.match(/[^.?!\n]+[.?!]*/g) ?? [];
  const left = sentences.filter((s) => !taken.some((e) => e.filter((w) => bag(s).has(w)).length >= 0.7 * e.length));
  return left.length === sentences.length ? said : left.map((s) => s.trim()).filter(Boolean).join(" ");
}

// A receipt for a recording that had no task: "Recorded the email video".
const RECORDED = /^(?:re-?)?(?:recorded|shot|filmed)\s+/i;

/** The last question round in a transcript, as the answer route wrote it. */
function lastRound(transcript: string): { asked: string; said: string } {
  const [, asked = "", said = ""] = /^Saxi asked: ([\s\S]*?)\n(?:They|He) answered: ([\s\S]*)$/.exec(transcript.slice(Math.max(0, transcript.lastIndexOf("Saxi asked: ")))) ?? [];
  return { asked, said: said.trim() };
}

// Did they say when it goes out? "It goes live soon" or "video 2 on Friday" is their word; "Claude is editing it now" and
// "recorded it on Monday" are not.
const SAID = /\b(?:publish\w*|post(?:s|ed|ing)?|upload\w*|schedul\w*|releas\w*|ship\w*|live|online|out|up|youtube)\b|^(?!.*\b(?:record|shot|film|edit)).*\b(?:tomorrow|weekend|next week|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i;
// "Published video 2", "recorded, edited and published it": it is out already.
const OUT = /(?:^|,|\b(?:and|then|already|just|also)\b)\s*(?:published|posted|uploaded|scheduled)\b/i;

/**
 * "Say it tonight", made sure of in code. Their answer to the evening's question always reaches the piece it was asked
 * about, also when the model left it out. No question offers to move, shorten or drop the order's work. What they
 * recorded gets its day to publish, also when they ticked it in Tasks. And in the evening the last question asks for the points of the next recording, when
 * they are still to be said. The pick the order adds to every debrief never costs them another one, and never quotes
 * them. `askedOnly`: they only asked Saxi something, so that pick isn't a change of theirs. Changes nothing without an
 * order. Running it twice gives the same, so it can follow a pass that changes the cards.
 */
export function sayTonight<T extends Pick<Extraction, "ops" | "questions" | "energy">>(x: T, ctx: ExtractionContext, transcript: string, askedOnly = false): T {
  const { order } = ctx;
  if (!order) return x;
  if (askedOnly && x.ops.every((o) => o.op === "plan_today" && o.item_id === order.piece?.id && !o.text.trim())) return { ...x, ops: [] };
  const own = inOrder(ctx, x.ops);
  const isPick = (o: Op) => o.op === "plan_today" && own(o);
  const openItem = (id: string) => ctx.openItems.find((i) => i.id === id);                 // not there: new, or one they had let go
  // What a task is called from tonight on: the new words the same-work pass gave it, else its title in the list.
  const titled = (id: string, title: string) => x.ops.find((o) => "rename" in o && o.item_id === id)?.title ?? openItem(id)?.title ?? title;
  const titleOf = (o: Op) => titled(o.item_id, o.title);
  const out: Op[] = [];                                         // a video's two tasks end together: its other one
  const done = new Set(x.ops.filter((o) => o.op === "complete_item" || o.op === "drop_item").map((o) => o.item_id));
  const today = localDay(ctx.now);
  for (const o of x.ops.filter((o) => own(o) || o.item_id === order.id)) {
    const its = (i: { id: string; title: string; due: string }) =>
      o.op === "complete_item" && o.item_id === order.id ? isPublishing(i.title) && i.due !== "" && i.due <= today
        : o.op === "complete_item" ? publishes(titleOf(o), i.title) && !order.others?.includes(o.item_id)
        : o.op === "drop_item" && publishes(i.title, titleOf(o)) && !order.others?.includes(i.id);
    for (const i of ctx.openItems.filter((i) => i.project === order.project && !done.has(i.id) && its(i))) {
      done.add(i.id);
      out.push(card({ op: o.op, item_id: i.id, project_id: order.project_id, title: i.title, confidence: o.confidence, evidence: o.evidence }));
    }
  }
  const pieces = [order.piece, ...(order.rest ?? [])].filter((p): p is OrderPiece => p !== null && !done.has(p.id)).map((p) => ({ ...p, title: titled(p.id, p.title) }));
  let ops = [...x.ops, ...out].filter((o) => !(isPick(o) && o.item_id && done.has(o.item_id)));   // finished tonight: not tomorrow's

  // A recording they named tonight: a new task, or an old one that comes back.
  const fresh = ops.find((o) => (o.op === "create_item" || o.op === "reschedule_item") && own(o) && !openItem(o.item_id) && isRecording(o.title));
  const { asked, said } = lastRound(transcript);
  const askedFor = (title: string) => asked.includes(pointsOf(title) ?? "\0");
  // The words that only named it are no points; when there are more, they all count.
  const points = leftOver(said, ops) && leftOver(said, ops.filter((o) => o !== fresh));
  if (asked.startsWith(ASKED) && points && !declined(points) && !ops.some((o) => isPick(o) && o.text.trim())) {
    const piece = pieces.find((p) => askedFor(p.title));
    const at = ops.findIndex((o) => isPick(o) && (piece ? o.item_id === piece.id : !openItem(o.item_id) && isRecording(o.title)));   // no such piece: it is the new one
    const title = (piece ?? fresh)?.title ?? (askedFor(NEXT_VIDEO) ? NEXT_VIDEO : undefined);
    if (at >= 0) ops = ops.map((o, i) => (i === at ? { ...o, text: points } : o));
    else if (title) ops = [...ops, card({ op: "plan_today", item_id: piece?.id ?? "", project_id: order.project_id, title, text: points, occurred_on: order.day })];
  }

  // What they recorded is published two weekdays on: the day between is for the edit. Not when they named or picked its
  // day, it is out already, or the same recording is planned again: then only a part of it was done.
  const theirs = (i: { project: string }) => i.project === order.project, there = order.picked ?? [];
  const due_date = nextWeekday(nextWeekday(localDay(ctx.now)));
  const allOut = done.has(order.id) && !order.late;                                      // on a Monday that was last week's
  const recorded = [...ops.filter((o) => o.op === "complete_item" && own(o) && isRecording(titleOf(o))),
    ...ops.filter((o) => o.op === "log_done" && own(o) && RECORDED.test(o.title)).map((o) => ({ ...o, title: o.title.trim().replace(RECORDED, "Record ") })),   // it had no task
    ...(DEBRIEFS.includes(ctx.kind) ? order.recorded ?? [] : []).map((title) => card({ op: "complete_item", title }))];
  for (const r of allOut ? [] : recorded) {
    const about = (o: Op) => own(o) && !order.others?.includes(o.item_id) && publishes(titleOf(o), titleOf(r));
    const guess = (o: Op) => o.evidence.trim() !== "" && !SAID.test(o.evidence);           // the model's idea of a day, not theirs
    ops = ops.filter((o) => !(o.op === "plan_today" && about(o) && guess(o)));
    const its = ops.filter(about);
    const open = ctx.openItems.filter((i) => theirs(i) && !order.others?.includes(i.id) && (publishes(i.title, titleOf(r)) || its.some((o) => o.item_id === i.id)));
    if (open.some((i) => i.due || there.includes(i.id)) || its.some((o) => (o.due_date && !guess(o)) || ["plan_today", "complete_item", "drop_item"].includes(o.op))
      || OUT.test(r.evidence) || ops.some((o) => (o.op === "log_done" && OUT.test(o.title) && sameThing(o.title, titleOf(r))) || (o.op === "plan_today" && o.title === titleOf(r)))) continue;
    // Every card and every open copy gets the day (one without would be tomorrow's step); with none, a new task does.
    const cards = its.filter((o) => o.op === "create_item" || o.op === "reschedule_item");
    const added = { project_id: order.project_id, due_date, confidence: r.confidence };
    ops = [...ops.map((o) => (cards.includes(o) ? { ...o, due_date } : o)),
      ...open.filter((i) => !cards.some((o) => o.item_id === i.id)).map((i) => card({ op: "reschedule_item", item_id: i.id, title: i.title, ...added }))];
    if (!cards.length && !open.length) ops = [...ops, card({ op: "create_item", kind: "task", title: `Publish ${stepOf({ id: "", title: titleOf(r), notes: null }).name}`, ...added })];
  }

  // Applied, a new pick goes before the ones that day has already, and the last of three makes room for it. So the piece
  // that is next anyway needs no card there, unless they plan the day afresh or said its points.
  const mine = ops.find((o) => isPick(o) && o.occurred_on === order.day);
  if (mine && there.length && mine.item_id === pieces[0]?.id && !mine.text.trim()
    && !(order.evening && ops.some((o) => o.op === "plan_today" && !own(o) && o.occurred_on === order.day))) ops = ops.filter((o) => o !== mine);
  // A day has three places: the order's piece takes the first, wherever the model put it. (Picks go after the cards that make their tasks.)
  const turn = (o: Op) => (o.op !== "plan_today" ? 0 : isPick(o) && isPiece(titleOf(o)) ? 1 : 2);
  ops = [...ops].sort((a, b) => turn(a) - turn(b));
  // The card shows evidence as their words. For a pick the order added the model has none, and quoted its instructions.
  const heard = plain(transcript);
  ops = ops.map((o) => (isPick(o) && (o.item_id === pieces[0]?.id || !heard.includes(plain(o.evidence))) ? { ...o, evidence: "" } : o));

  const titles = ctx.openItems.filter(theirs).map((i) => i.title);
  const names = titles.map((title) => stepOf({ id: "", title, notes: null }).name.toLowerCase()).filter((n) => n.length > 4);
  const ours = words([order.title, ...ctx.projects.filter((p) => p.id === order.project_id).flatMap((p) => [p.name, ...p.aliases]),
    ...titles, ...ops.filter(own).map((o) => o.title)].join(" "));
  const others = words([VERBS, ...ctx.projects.filter((p) => p.id !== order.project_id).flatMap((p) => [p.name, ...p.aliases]),
    ...ctx.openItems.filter((i) => !theirs(i)).map((i) => `${i.title} ${i.committed_to}`), ...ops.filter((o) => !own(o)).map((o) => `${o.title} ${o.committed_to}`)].join(" "));
  const questions = x.questions.filter((q) => !q.includes(ASKED) && !offersLater(q, names, ours, others));

  // The piece they plan tonight (an outline or a course isn't one), else the next one, else a recording they only named; a
  // new one has no points yet. With nothing left to record and nothing waiting to be published, the next video.
  const plan = ops.find((o) => isPick(o) && isPiece(titleOf(o)) && o.occurred_on <= order.day) ?? (pieces.length ? undefined : fresh);
  const left = (!order.empty && ctx.openItems.some((i) => theirs(i) && !done.has(i.id) && isPiece(i.title)))
    || ops.some((o) => own(o) && !done.has(o.item_id) && isPiece(titleOf(o)) && !(isPublishing(titleOf(o)) && (o.due_date || o.occurred_on) > nextWeekday(order.day)));
  const next = !plan ? pieces[0] ?? (left ? undefined : { title: NEXT_VIDEO, ready: false })
    : openItem(plan.item_id) ? pieces.find((p) => p.id === plan.item_id) : { title: plan.title, ready: false };
  const ask = order.evening && !order.won && !order.asked && !allOut && DEBRIEFS.includes(ctx.kind) && next && !next.ready
    && x.energy !== 1 && !ILL.test(transcript) && !ops.some((o) => isPick(o) && o.text.trim()) && !askedIn(transcript);
  const last = ask ? pointsOf(next.title) : null;
  return { ...x, ops, questions: last ? [...questions.slice(0, 1), last] : questions };
}
