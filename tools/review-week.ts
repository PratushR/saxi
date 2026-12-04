// The weekly review, the Claude Code half (workflows/review-week.md, `/review`). The tick builds the review on
// Sunday evening; this pulls it (building it first if needed) with what a written take needs, and saves that take.
// Run: npx tsx --env-file=.env tools/review-week.ts pull [--week YYYY-MM-DD]
//      npx tsx --env-file=.env tools/review-week.ts save [--week YYYY-MM-DD] <take.md>
// --week: the review's last day (default: the latest review day up to today, Sunday unless Settings says otherwise).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ReviewContent } from "@/lib/review/build";
import { storeWeek } from "@/lib/review/load";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";
import { addDays, dayOfWeek, dayStart, localDay } from "@/lib/time";

const OUT = join(".tmp", "review");
const BANNED = /\b(overdue|failed|failure|missed|streak)\b/i;
const MAX_CHARS = 1500;

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const weekArg = rest.includes("--week") ? rest[rest.indexOf("--week") + 1] : undefined;
  const file = rest.filter((a, i) => a !== "--week" && rest[i - 1] !== "--week")[0];
  if (command !== "pull" && command !== "save") throw new Error("usage: tools/review-week.ts pull|save [--week YYYY-MM-DD] [take.md]");
  if (weekArg && !/^\d{4}-\d{2}-\d{2}$/.test(weekArg)) throw new Error("--week takes a day, YYYY-MM-DD");

  const db = createAdminClient();
  const userId = await getOwnerId(db);
  const { data: settings } = await db.from("settings").select("weekly_review_dow, stale_after_days").eq("user_id", userId).single();
  let end = weekArg ?? localDay();
  while (!weekArg && dayOfWeek(end) !== (settings?.weekly_review_dow ?? 0)) end = addDays(end, -1);
  const start = addDays(end, -6);

  if (command === "pull") {
    const { id, content } = await storeWeek(db, userId, end, settings?.stale_after_days ?? 7);
    const [entries, sessions, notes, previous] = await Promise.all([
      db.from("entries").select("entry_day, summary, kind").eq("user_id", userId).in("status", ["applied", "answered"])
        .gte("entry_day", start).lte("entry_day", end).order("created_at"),
      db.from("time_sessions").select("started_at, ended_at, title, auto, project_id").eq("user_id", userId).not("ended_at", "is", null)
        .gte("started_at", dayStart(start).toISOString()).lt("started_at", dayStart(addDays(end, 1)).toISOString()).order("started_at"),
      db.from("notes").select("title, updated_at, note_meta(title)").eq("user_id", userId).is("trashed_at", null)
        .gte("updated_at", dayStart(start).toISOString()).lt("updated_at", dayStart(addDays(end, 1)).toISOString()),
      db.from("reviews").select("period_start, content->>headline").eq("user_id", userId).eq("period", "week").lt("period_start", start)
        .order("period_start", { ascending: false }).limit(1).maybeSingle(),
    ]);
    const pull = {
      review_id: id, week: { start, end }, content,
      debriefs: (entries.data ?? []).filter((e) => e.summary).map((e) => ({ day: e.entry_day, kind: e.kind, summary: e.summary })),
      sessions: (sessions.data ?? []).map((s) => ({ day: localDay(new Date(s.started_at)), title: s.title, witnessed: s.auto, minutes: Math.round((Date.parse(s.ended_at!) - Date.parse(s.started_at)) / 60_000) })),
      notes_touched: (notes.data ?? []).map((n) => n.title || (n.note_meta as unknown as { title?: string } | null)?.title || "(untitled)"),
      previous_week: previous.data ?? null,
    };
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, "pull.json"), JSON.stringify(pull, null, 2));
    console.log(`Week ${start} to ${end}: ${content.headline}`);
    console.log(`Wrote ${join(OUT, "pull.json")} (${pull.debriefs.length} debriefs, ${pull.sessions.length} sessions, ${pull.notes_touched.length} notes touched).`);
    return;
  }

  if (!file) throw new Error("save needs the file with the written take");
  const text = readFileSync(file, "utf8").trim();
  if (!text) throw new Error("The take is empty");
  if (text.length > MAX_CHARS) throw new Error(`The take is ${text.length} characters; keep it under ${MAX_CHARS}`);
  const banned = BANNED.exec(text);
  if (banned) throw new Error(`The take says "${banned[0]}"; Saxi never does (copy rules in CLAUDE.md)`);
  if (/^#|\*\*|^\s*[-*] /m.test(text)) throw new Error("Write plain paragraphs: the review shows the take as text, without Markdown");
  const { data: review, error } = await db.from("reviews").select("id, content").eq("user_id", userId).eq("period", "week").eq("period_start", start).maybeSingle();
  if (error) throw error;
  if (!review) throw new Error(`No review for the week ${start} to ${end} yet; run pull first`);
  const content: ReviewContent = { ...(review.content as ReviewContent), narrative: { text, at: new Date().toISOString(), by: "Claude Code (/review)" } };
  const saved = await db.from("reviews").update({ content, updated_at: new Date().toISOString() }).eq("id", review.id);
  if (saved.error) throw saved.error;
  console.log(`Saved the take on the week ${start} to ${end}; it shows under the headline in Saxi → Today → Your week.`);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
