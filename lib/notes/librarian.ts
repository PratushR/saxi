// The librarian (/note-lib, docs/NOTES_PLAN.md): the plan Claude writes in .tmp/notes/plan.json, checked with Zod
// before apply_librarian_plan() runs it, and the titles every screen shows.
import { z } from "zod";

// Note ids are any 8-4-4-4-12 hex: imported voice notes have derived ids that aren't strict v4 uuids.
const id = z.guid();
const name = z.string().trim().min(1).max(80);

export const PlanOp = z.discriminatedUnion("op", [
  // Creates a topic or thread, or updates one (by id). `ref` names it for later ops in the same plan. `parent` (a topic id
  // or an earlier ref; "" = none) makes it a subtopic: one level only, topics only.
  z.object({
    op: z.literal("topic"), ref: z.string().min(1), id: id.optional(), kind: z.enum(["topic", "thread"]).default("topic"),
    name, summary: z.string().optional(), sources: z.array(id).optional(), parent: z.string().optional(),
  }),
  z.object({ op: z.literal("title"), note_id: id, title: z.string().trim().min(1).max(120) }),
  z.object({ op: z.literal("file"), note_id: id, topic: z.string().min(1) }),           // a topic id or a ref
  z.object({ op: z.literal("unfile"), note_id: id }),                                   // back to Other notes
  z.object({ op: z.literal("link"), a: id, b: id, why: z.string().optional() }),
  z.object({ op: z.literal("merge"), into: id, from: id }),
  z.object({ op: z.literal("archive"), note_id: id }),
  z.object({ op: z.literal("archive_topic"), topic: z.string().min(1) }),
  z.object({ op: z.literal("seen"), note_ids: z.array(id) }),
  // His words, given shape: headings, emphasis, lists and spacing (his ask, 31 Oct). `updated_at` is the note's as
  // pulled: an edit of his since then wins and the format is skipped. formatProblem() checks every word is kept.
  z.object({ op: z.literal("format"), note_id: id, body: z.string().min(1).max(200_000), updated_at: z.string().min(10) }),
]);
export type PlanOp = z.infer<typeof PlanOp>;

export const Plan = z.object({
  meta: z.object({ workflow: z.string().min(1), model: z.string().min(1) }),
  ops: z.array(PlanOp),
}).superRefine((plan, ctx) => {
  const refs = new Set(plan.ops.flatMap((o) => (o.op === "topic" ? [o.ref] : [])));
  plan.ops.forEach((o, i) => {
    const bad = (message: string) => ctx.addIssue({ code: "custom", path: ["ops", i], message });
    if ((o.op === "file" || o.op === "archive_topic") && !refs.has(o.topic) && !id.safeParse(o.topic).success) {
      bad(`topic "${o.topic}" is neither a topic id nor a ref made in this plan`);
    }
    if (o.op === "topic" && o.parent) {
      if (o.kind !== "topic") bad("only a topic can be a subtopic, not a thread");
      const earlier = plan.ops.slice(0, i).some((p) => p.op === "topic" && p.ref === o.parent);
      if (!earlier && !id.safeParse(o.parent).success) bad(`parent "${o.parent}" is neither a topic id nor a ref made earlier in this plan`);
      if (o.parent === o.ref || o.parent === o.id) bad("a topic can't be its own parent");
    }
    if (o.op === "link" && o.a === o.b) bad("a note can't link to itself");
    if (o.op === "merge" && o.into === o.from) bad("a note can't merge into itself");
  });
});
export type Plan = z.infer<typeof Plan>;

type TitleSource = { title: string; body: string };

/** His title, else the librarian's, else "" (the card then shows no heading). */
export const ownOrLibrarianTitle = (n: TitleSource, meta?: { title: string } | null) => n.title.trim() || meta?.title.trim() || "";

/** `note_meta(title)` embedded in a notes select: an object at runtime (one-to-one), typed as an array by supabase-js. */
export const embeddedMeta = (m: unknown) => (Array.isArray(m) ? m[0] : m) as { title: string } | null | undefined;

/** What a note is called everywhere: his title, else the librarian's, else its first line (Markdown marks dropped). */
export function shownTitle(n: TitleSource, meta?: { title: string } | null): string {
  const first = n.body.split("\n").find((l) => l.trim())?.replace(/^\s*(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?)/, "");
  return ownOrLibrarianTitle(n, meta) || (first ?? "").trim().slice(0, 60);
}

const HEADING = /^\s{0,3}#{1,6}\s+/;
const BOX = /^\s*[-*+]\s+\[([ xX])\]\s+/;
const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const lines = (md: string) => md.replace(/\r\n/g, "\n").split("\n");
/** The body's words in order, headings left out, list and checkbox marks dropped (they're shape, not words). */
const bodyWords = (md: string) => wordsOf(lines(md).filter((l) => !HEADING.test(l))
  .map((l) => l.replace(/^\s*(?:>\s*)*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)?/, "")).join("\n"));
const headingsOf = (md: string) => lines(md).filter((l) => HEADING.test(l)).map((l) => wordsOf(l.replace(HEADING, "")).join(" "));
const boxesOf = (md: string) => lines(md).filter((l) => BOX.test(l)).map((l) => `${l.match(BOX)![1].trim() ? "x" : " "} ${wordsOf(l.replace(BOX, "")).join(" ")}`);

// Filler a format may take out of dictated text (his yes, 31 Oct): sounds, and the spoken fillers he named. Anything
// else must stay. ponytail: "like" as a verb ("I like it") passes the check too; the workflow says keep it, History
// keeps the original either way.
const FILLER = new Set(["um", "umm", "uh", "uhh", "uhm", "er", "erm", "ah", "hmm", "mm", "like", "basically"]);
const FILLER_PAIRS = ["you know", "i mean"];

/**
 * Walks the note's words against the format's: the same words in the same order, except filler taken out and words
 * said twice by a stumble ("the the", "becomes the becomes the", up to 4 words) said once. Returns where they part, or
 * -1 and how many words came out.
 */
function align(a: string[], b: string[]): { ok: boolean; i: number; j: number; dropped: number } {
  let i = 0, j = 0, dropped = 0;
  const same = (x: number, y: number, k: number) => x >= 0 && y + k <= a.length && a.slice(x, x + k).join(" ") === a.slice(y, y + k).join(" ");
  while (i < a.length) {
    const pair = FILLER_PAIRS.find((p) => a.slice(i, i + 2).join(" ") === p);
    // "I mean, I haven't" → "I haven't": a filler pair the format doesn't carry on with is gone, even when its first
    // word matches what comes next
    if (pair && b.slice(j, j + 2).join(" ") !== pair) { i += 2; dropped += 2; continue; }
    if (j < b.length && a[i] === b[j]) { i++; j++; continue; }
    // a repeat of the words before or after it, or of the words just kept ("my like my second brain" → "my second brain")
    const k = [4, 3, 2, 1].find((n) => same(i - n, i, n) || same(i + n, i, n) || (j >= n && a.slice(i, i + n).join(" ") === b.slice(j - n, j).join(" ")));
    const skip = FILLER.has(a[i]) ? 1 : pair ? 2 : k ?? 0;
    if (!skip) return { ok: false, i, j, dropped };
    i += skip;
    dropped += skip;
  }
  return { ok: j === b.length, i, j, dropped };
}

/** How many words a format took out (filler and stumbles), for the dry run. */
export const fillerDropped = (before: string, after: string) => align(bodyWords(before), bodyWords(after)).dropped;

/**
 * A format may only give his words shape: headings added on their own lines, bold and italics, lists, spacing, and
 * filler and stumbles taken out (see align). Every other word of the body stays, in order (case and punctuation
 * aside); his own headings stay; his checkboxes stay checkboxes, ticked or not. Null when the format keeps all that,
 * else what it broke.
 */
export function formatProblem(before: string, after: string): string | null {
  const a = bodyWords(before), b = bodyWords(after);
  const { ok, i, j } = align(a, b);
  if (!ok) return `words differ at word ${i + 1}: "${a.slice(i, i + 6).join(" ")}" became "${b.slice(j, j + 6).join(" ")}"`;
  const had = headingsOf(after);
  const lost = headingsOf(before).find((h) => !had.includes(h));
  if (lost !== undefined) return `his heading "${lost}" is gone`;
  const theirs = headingsOf(before);
  const long = had.find((h) => h.split(" ").length > 8 && !theirs.includes(h));            // a long heading of theirs may stay
  if (long) return `heading "${long}" is longer than 8 words`;
  if (boxesOf(before).join("\n") !== boxesOf(after).join("\n")) return "his checkboxes changed";
  return null;
}

/**
 * Archives and topic renames touch what he sees, so the librarian asks before applying a plan with them. Merges don't
 * (his note of 9 Nov): they apply, and the week's merges show Wednesday to Friday with Keep / Undo (note_merges).
 */
export const asksFirst = (plan: Plan, topic: (id: string) => string) => plan.ops.some((o) =>
  o.op === "archive" || o.op === "archive_topic" || (o.op === "topic" && o.id !== undefined && topic(o.id) !== o.name));

/**
 * The dry run in plain words. `note` and `topic` turn ids into names; a topic made in this plan is named by
 * its op. One line per change, grouped and counted.
 */
export function describePlan(plan: Plan, note: (id: string) => string, topic: (id: string) => string): string[] {
  const made = new Map(plan.ops.flatMap((o) => (o.op === "topic" ? [[o.ref, o.name] as const] : [])));
  const topicName = (t: string) => made.get(t) ?? topic(t);
  const q = (s: string) => `"${s}"`;
  const groups: [string, string[]][] = [
    ["Topics", plan.ops.flatMap((o) => o.op !== "topic" ? [] : [
      `${o.id ? (topic(o.id) !== o.name ? `rename ${q(topic(o.id))} to` : "update") : "new"} ${o.kind} ${q(o.name)}`
        + (o.parent ? ` under ${q(topicName(o.parent))}` : o.parent === "" ? " · back to the top" : "")
        + (o.summary !== undefined ? ` · summary (${o.summary.split("\n").filter((l) => l.trim()).length} lines, ${o.sources?.length ?? 0} notes cited)` : ""),
    ])],
    ["Title", plan.ops.flatMap((o) => (o.op === "title" ? [`${q(note(o.note_id))} → ${o.title}`] : []))],
    ["File", plan.ops.flatMap((o) => (o.op === "file" ? [`${q(note(o.note_id))} → ${topicName(o.topic)}`] : []))],
    ["Back to Other notes", plan.ops.flatMap((o) => (o.op === "unfile" ? [q(note(o.note_id))] : []))],
    ["Link", plan.ops.flatMap((o) => (o.op === "link" ? [`${q(note(o.a))} ↔ ${q(note(o.b))}${o.why ? ` (${o.why})` : ""}`] : []))],
    ["Merge (Keep / Undo on Wednesday's card)", plan.ops.flatMap((o) => (o.op === "merge" ? [`${q(note(o.from))} into ${q(note(o.into))}, every word kept; the copy goes to Trash`] : []))],
    ["Archive (asks first)", plan.ops.flatMap((o) => (o.op === "archive" ? [q(note(o.note_id))] : []))],
    ["Archive topic (asks first)", plan.ops.flatMap((o) => (o.op === "archive_topic" ? [topicName(o.topic)] : []))],
    ["Format", plan.ops.flatMap((o) => (o.op === "format" ? [`${q(note(o.note_id))} · ${shape(o.body)}`] : []))],
    ["Read", plan.ops.flatMap((o) => (o.op === "seen" ? [`${o.note_ids.length} notes marked as read`] : []))],
  ];
  return groups.flatMap(([label, lines]) => (lines.length ? [`${label} · ${lines.length}`, ...lines.map((l) => `  ${l}`)] : []));
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What a format gives a note, for the dry run: "4 headings · 9 list items · 14 paragraphs". */
export function shape(body: string): string {
  const ls = lines(body);
  const heads = ls.filter((l) => HEADING.test(l)).length;
  const items = ls.filter((l) => /^\s*(?:[-*+]|\d+[.)])\s+/.test(l)).length;
  const paras = body.split(/\n\s*\n/).filter((b) => b.trim() && !HEADING.test(b.trim())).length;
  return [heads && plural(heads, "heading"), items && plural(items, "list item"), plural(paras, "paragraph")].filter(Boolean).join(" · ");
}

/** A tidy in plain sentences for the phone: the counts from its report, the names from its plan. */
export function tidyLines(plan: Plan, counts: Record<string, number>, topic: (id: string) => string): string[] {
  const made = new Map(plan.ops.flatMap((o) => (o.op === "topic" ? [[o.ref, o.name] as const] : [])));
  const name = (t: string) => made.get(t) ?? topic(t);
  const n = (k: string) => counts[k] ?? 0;
  const filed = new Map<string, number>();
  for (const o of plan.ops) if (o.op === "file") filed.set(name(o.topic), (filed.get(name(o.topic)) ?? 0) + 1);
  const summarised = plan.ops.flatMap((o) => (o.op === "topic" && o.summary !== undefined ? [o.name] : []));
  const archivedTopics = plan.ops.flatMap((o) => (o.op === "archive_topic" ? [name(o.topic)] : []));
  return [
    n("titled") && `Gave titles to ${plural(n("titled"), "note")}`,
    n("filed") && `Put ${plural(n("filed"), "note")} into ${[...filed].map(([t, c]) => (filed.size > 1 ? `${t} (${c})` : t)).join(", ")}`,
    n("unfiled") && `Moved ${plural(n("unfiled"), "note")} back to Other notes`,
    n("linked") && `Linked ${plural(n("linked"), "pair")} of related notes`,
    n("summaries") && `${summarised.length === 1 ? "Wrote the summary" : "Wrote summaries"} for ${summarised.join(", ")}`,
    n("formatted") && `Gave ${plural(n("formatted"), "note")} headings, lists and spacing, filler taken out (the original is in History)`,
    n("merged") && `Merged ${plural(n("merged"), "duplicate")}: every word kept, the copy is in Trash`,
    n("archived") && `Archived ${plural(n("archived"), "note")}`,
    n("topics_archived") && `Archived ${plural(n("topics_archived"), "topic")} with too few notes: ${archivedTopics.join(", ")}`,
  ].filter((l): l is string => Boolean(l));
}
