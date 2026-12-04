// The librarian's writing (docs/NOTES_PLAN.md, workflows/note-lib.md): checks .tmp/notes/plan.json, prints it in plain
// words, and applies it in one transaction (apply_librarian_plan) or undoes a tidy (undo_librarian_run).
// Run: npx tsx --env-file=.env tools/notes-apply.ts             dry run (the default): the plan in plain words
//      npx tsx --env-file=.env tools/notes-apply.ts --apply     writes it and prints the report
//      npx tsx --env-file=.env tools/notes-apply.ts --undo [id] undoes a tidy (default: the newest one not undone)
//      --plan <file> reads another plan file
import { readFileSync } from "node:fs";
import { asksFirst, describePlan, Plan, shownTitle } from "@/lib/notes/librarian";
import { notesState, planProblems } from "@/lib/night/tidy";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";

const arg = (flag: string) => {
  const i = process.argv.indexOf(flag);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const COUNTS: [string, string][] = [
  ["titled", "titled"], ["filed", "filed"], ["linked", "linked"], ["topics_created", "new topics"], ["summaries", "summaries"],
  ["merged", "merged"], ["archived", "archived"], ["topics_archived", "topics archived"], ["unfiled", "back to Other notes"], ["seen", "read"],
  ["kept_your_title", "kept your title"], ["kept_your_topic", "kept your topic"],
  ["formatted", "formatted"], ["kept_your_edit", "left as you changed them since the pull"],
];

async function main() {
  const db = createAdminClient();
  const userId = await getOwnerId(db);

  if (process.argv.includes("--undo")) {
    let runId = arg("--undo");
    if (!runId || runId.startsWith("--")) {
      const { data, error } = await db.from("librarian_runs").select("id").eq("user_id", userId).is("undone_at", null)
        .order("ran_at", { ascending: false }).limit(1);
      if (error) throw error;
      if (!data?.length) return console.log("Nothing to undo.");
      runId = data[0].id as string;
    }
    const { data, error } = await db.rpc("undo_librarian_run", { p_run: runId });
    if (error) throw error;
    return console.log(`Undone: tidy ${runId}. Put back ${data.notes} notes' text, ${data.meta} notes' titles/topics/links, ${data.topics} topics.`);
  }

  const parsed = Plan.safeParse(JSON.parse(readFileSync(arg("--plan") ?? ".tmp/notes/plan.json", "utf8")));
  if (!parsed.success) {
    for (const i of parsed.error.issues) console.error(`plan.${i.path.join(".")}: ${i.message}`);
    throw new Error("The plan doesn't match the format in workflows/note-lib.md; nothing was written.");
  }
  const plan = parsed.data;

  // Every id must be one of his notes (outside the Trash) or topics; formats keep every word (lib/night/tidy.ts).
  const state = await notesState(db, userId);
  const { problems, fillers, stale } = planProblems(plan, state);
  for (const t of stale) console.warn(`note "${t}" changed since the pull: its format will be skipped`);
  if (problems.length) {
    for (const p of [...new Set(problems.map((x) => x.why))]) console.error(p);
    throw new Error("The plan has problems (above); nothing was written.");
  }
  const noteById = state.notes;
  const metaTitle = state.metaTitle;
  const topicById = new Map([...state.topics].map(([id, t]) => [id, t.name]));

  const note = (id: string, after = false) => {
    const n = noteById.get(id);
    return n ? shownTitle(n, (after && planned.get(id)) || metaTitle.get(id)) || "(empty note)" : id;
  };
  const planned = new Map(plan.ops.flatMap((o) => (o.op === "title" ? [[o.note_id, { title: o.title }] as const] : [])));
  const topic = (id: string) => topicById.get(id) ?? id;

  if (!process.argv.includes("--apply")) {
    console.log(describePlan(plan, note, topic).join("\n") || "The plan changes nothing.");
    if (fillers.length) console.log(`Filler · ${fillers.length}\n${fillers.join("\n")}`);
    console.log(asksFirst(plan, topic) ? "\nAsks first: this plan archives or renames (move those to the questions queue)." : "\nNothing to ask: titles, filing, links, summaries and formatting only.");
    console.log("Dry run: nothing was written. Add --apply to write it.");
    return;
  }

  const { data, error } = await db.rpc("apply_librarian_plan", { p_user: userId, p_plan: plan });
  if (error) throw error;
  const c = data.counts as Record<string, number>;
  console.log(`Applied in one go (tidy ${data.run_id}).`);
  console.log(COUNTS.filter(([k]) => c[k]).map(([k, label]) => `${c[k]} ${c[k] === 1 ? label.replace("summaries", "summary").replace("topics", "topic") : label}`)
    .join(" · ") || "Nothing changed.");
  for (const x of data.connections as { a: string; b: string; why: string | null }[]) {
    console.log(`  ${note(x.a, true)} ↔ ${note(x.b, true)}${x.why ? `: ${x.why}` : ""}`);   // named as they are now
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
