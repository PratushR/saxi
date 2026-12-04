// The librarian's questions, one queue for the night run, /note-lib and the Notes card (his note of 7 Nov; table
// librarian_asks). Archives and renames of notes and topics, merges and archives of projects never apply without his
// yes: they're asked here, answered in the app (or in a session), and applied by the next run. Note merges no longer
// ask (his note of 9 Nov): they go in the plan and show on the Wednesday card. The queue itself is lib/night/asks.ts.
// Run: npx tsx --env-file=.env tools/asks.ts pull            what's open, what he said yes to (not applied yet), what he said no to
//      npx tsx --env-file=.env tools/asks.ts add [file]      adds questions from .tmp/asks/new.json (a question asked before is skipped)
//      npx tsx --env-file=.env tools/asks.ts apply [--dry]   applies every yes not applied yet, one at a time, then archives empty topics
//      npx tsx --env-file=.env tools/asks.ts answer <id> yes|no   his answer, given in a session
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { addAsks, applyYes, mergeOpenAsks, NewAsk } from "@/lib/night/asks";
import { archiveEmptyTopics } from "@/lib/night/tidy";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";

export { askKey, NewAsk } from "@/lib/night/asks";

async function main() {
  const [cmd, a1, a2] = process.argv.slice(2);
  const db = createAdminClient();
  const userId = await getOwnerId(db);

  if (cmd === "pull") {
    const { data: rows, error } = await db.from("librarian_asks").select("*").eq("user_id", userId).order("created_at");
    if (error) throw error;
    const out = {
      open: rows.filter((r) => !r.answer).map(({ id: i, area, question, why, op }) => ({ id: i, area, question, why, op })),
      yes_to_apply: rows.filter((r) => r.answer === "yes" && !r.applied_at).map(({ id: i, area, question, op }) => ({ id: i, area, question, op })),
      said_no: rows.filter((r) => r.answer === "no").map((r) => ({ key: r.key, question: r.question })),
    };
    mkdirSync(".tmp/asks", { recursive: true });
    writeFileSync(".tmp/asks/pull.json", JSON.stringify(out, null, 2));
    console.log(`Open ${out.open.length} · yes, waiting to apply ${out.yes_to_apply.length} · said no ${out.said_no.length} → .tmp/asks/pull.json`);
    for (const r of out.open) console.log(`  ? ${r.question}${r.why ? ` (${r.why})` : ""}  [${r.id}]`);
    return;
  }

  if (cmd === "add") {
    const parsed = z.array(NewAsk).safeParse(JSON.parse(readFileSync(a1 ?? ".tmp/asks/new.json", "utf8")));
    if (!parsed.success) throw new Error(`Questions don't check out: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    const added = await addAsks(db, userId, parsed.data);
    console.log(`Asked ${added} new; ${parsed.data.length - added} were asked before (a "no" stays a no).`);
    return;
  }

  if (cmd === "answer") {
    if (!a1 || (a2 !== "yes" && a2 !== "no")) throw new Error("usage: asks.ts answer <id> yes|no");
    const { error } = await db.from("librarian_asks").update({ answer: a2, answered_at: new Date().toISOString() }).eq("id", a1).eq("user_id", userId);
    if (error) throw error;
    return console.log(`Answered ${a2}.`);
  }

  if (cmd === "apply") {
    const dry = process.argv.includes("--dry");
    const lines = [...await applyYes(db, userId, dry), ...(dry ? [] : await mergeOpenAsks(db, userId))];
    // Topics with no live note left go to the archive on their own (nothing on screen changes; Undo from the app).
    const empty = dry ? [] : await archiveEmptyTopics(db, userId);
    if (empty.length) lines.push(`✓ Archived ${empty.length} empty topic${empty.length === 1 ? "" : "s"}: ${empty.join(", ")}`);
    console.log(lines.join("\n") || "Nothing he said yes to is waiting.");
    return;
  }

  throw new Error("usage: asks.ts pull | add [file] | apply [--dry] | answer <id> yes|no");
}

if (process.argv[1]?.endsWith("asks.ts")) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
