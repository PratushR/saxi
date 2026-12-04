// What people said when Saxi asked "How is Saxi going?" (lib/feedback.ts), and the weekly "what to improve" note in
// the owner's Hive (workflows/review-week.md, part 2). That note has two sections with a line between them, always in
// this order, so he can tell at a glance whose ask is whose: "From my notes" (his own "saxi upgrades" notes of the
// week), then "From users" (the week's feedback).
//   npx tsx --env-file=.env tools/feedback.ts [days]                              a quick look, with who said it (7 days)
//   npx tsx --env-file=.env tools/feedback.ts pull [--week YYYY-MM-DD]            → .tmp/review/upgrades.json (no names or emails)
//   npx tsx --env-file=.env tools/feedback.ts save <file.md> [--week …] [--replace]   writes the note "<day> saxi upgrades: what to improve"
// --week: the last day of the 7 (default today). Reviews are approved in the app: Settings → Reviews to approve.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { asUser } from "@/lib/request-user";
import { createAdminClient, everyUser, getOwnerId } from "@/lib/supabase/admin";
import { addDays, dayStart, localDay } from "@/lib/time";

const db = createAdminClient();
const OUT = join(".tmp", "review");
const SUFFIX = " saxi upgrades: what to improve";
/** The note's shape: his section, the line, the users' section. */
export const SHAPE = /^## From my notes\n[\s\S]*\n---\n+## From users\n[\s\S]*\S/;

const args = process.argv.slice(2);
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

async function look(days: number) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const [answers, reviews, users] = await Promise.all([
    db.from("feedback").select("user_id, rating, words, created_at").gte("created_at", since).order("created_at"),
    db.from("testimonials").select("user_id, words, name, status, created_at").order("created_at"),
    everyUser(db),
  ]);
  if (answers.error ?? reviews.error ?? users.error) throw answers.error ?? reviews.error ?? users.error;
  const email = new Map(users.data.users.map((u) => [u.id, u.email ?? "?"]));
  const count = (r: string | null) => answers.data.filter((a) => a.rating === r).length;
  console.log(`Last ${days} days: ${count("good")} good · ${count("fine")} fine · ${count("bad")} bad · ${count(null)} closed without answering`);
  for (const a of answers.data.filter((x) => x.words)) console.log(`\n[${a.rating}] ${a.created_at.slice(0, 10)} · ${email.get(a.user_id)}\n${a.words}`);
  const waiting = reviews.data.filter((r) => r.status === "pending");
  console.log(`\nReviews: ${reviews.data.filter((r) => r.status === "approved").length} approved, ${waiting.length} waiting for a Yes or No${waiting.length ? " (Settings → Reviews to approve)" : ""}`);
  for (const r of waiting) console.log(`\n${r.name} · ${email.get(r.user_id)}\n${r.words}`);
}

async function main() {
  const command = args[0] === "pull" || args[0] === "save" ? args[0] : null;
  if (!command) return look(Number(args[0]) || 7);
  const ownerId = await getOwnerId(db);
  await asUser(ownerId, async () => {                         // days in his zone
    const end = flag("--week") ?? localDay();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) throw new Error("--week takes a day, YYYY-MM-DD");
    const start = addDays(end, -6);
    const [from, to] = [dayStart(start).toISOString(), dayStart(addDays(end, 1)).toISOString()];
    const title = `${end}${SUFFIX}`;

    if (command === "pull") {
      const [notes, answers, waiting] = await Promise.all([
        db.from("notes").select("title, body, created_at, note_meta(title)").eq("user_id", ownerId).is("trashed_at", null).gte("updated_at", from).lt("created_at", to).order("created_at"),
        db.from("feedback").select("rating, words, created_at").gte("created_at", from).lt("created_at", to).order("created_at"),
        db.from("testimonials").select("user_id", { count: "exact", head: true }).eq("status", "pending"),
      ]);
      if (notes.error ?? answers.error ?? waiting.error) throw notes.error ?? answers.error ?? waiting.error;
      const named = (notes.data ?? []).map((n) => ({ title: n.title || (n.note_meta as unknown as { title?: string } | null)?.title || "", day: localDay(new Date(n.created_at)), body: n.body as string }));
      const count = (r: string | null) => answers.data.filter((a) => a.rating === r).length;
      const pull = {
        week: { start, end }, note_title: title,
        my_notes: named.filter((n) => /saxi/i.test(n.title) && /upgrade/i.test(n.title) && !n.title.endsWith(SUFFIX)),
        users: {
          counts: `${count("good")} good · ${count("fine")} fine · ${count("bad")} bad · ${count(null)} closed without answering`,
          words: answers.data.filter((a) => a.words).map((a) => ({ rating: a.rating, day: localDay(new Date(a.created_at)), words: a.words })),
        },
        reviews_waiting: waiting.count ?? 0,
      };
      mkdirSync(OUT, { recursive: true });
      writeFileSync(join(OUT, "upgrades.json"), JSON.stringify(pull, null, 2));
      return console.log(`Week ${start} to ${end}: ${pull.my_notes.length} of his upgrade notes, ${pull.users.counts}, ${pull.users.words.length} with words. Wrote ${join(OUT, "upgrades.json")}.`);
    }

    const file = args.slice(1).find((a, i, rest) => !a.startsWith("--") && rest[i - 1] !== "--week");
    if (!file) throw new Error("save needs the file with the note");
    const body = readFileSync(file, "utf8").replace(/\r\n/g, "\n").trim();
    if (!SHAPE.test(body)) throw new Error('The note needs both sections with the line between them, in this order: "## From my notes", then a line "---", then "## From users".');
    if (body.length > 20_000) throw new Error(`The note is ${body.length} characters; keep it under 20,000`);
    const old = await db.from("notes").select("id, body").eq("user_id", ownerId).eq("title", title).is("trashed_at", null).limit(1).maybeSingle();
    if (old.error) throw old.error;
    if (old.data && !args.includes("--replace")) throw new Error(`"${title}" is already in his notes. He may have written in it: read it first, then pass --replace to overwrite.`);
    if (old.data) console.log(`Replacing. The text until now:\n${old.data.body}\n`);
    const done = old.data
      ? await db.from("notes").update({ body, updated_at: new Date().toISOString() }).eq("id", old.data.id).eq("user_id", ownerId)
      : await db.from("notes").insert({ id: randomUUID(), user_id: ownerId, title, body });
    if (done.error) throw done.error;
    console.log(`Saved "${title}" to his notes. The librarian files it tonight.`);
  });
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
