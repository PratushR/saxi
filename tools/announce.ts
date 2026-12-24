// A tip email to everyone who asked for them: people who agreed to the Terms and whose latest "Tips and offers by
// email" choice is on (Privacy Policy: tips need that consent). Everyone else is listed and left alone.
// Run: npx tsx --env-file=.env tools/announce.ts watcher              who would get it (sends nothing)
//      npx tsx --env-file=.env tools/announce.ts watcher --send       send it
//      npx tsx --env-file=.env tools/announce.ts watcher --to a@b.com one person, whatever their tips choice: his call, one
//                                                                      at a time; the email says it's a one-off note from him
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { sendEmail, storesEmail, watcherEmail } from "@/lib/email";
import { asTip } from "@/lib/lifecycle";
import { STORE_APPS } from "@/lib/stores";
import { createAdminClient, everyUser } from "@/lib/supabase/admin";

// `stores` only with NEXT_PUBLIC_STORE_APPS=1: a self-hosted copy has no app in the stores to announce.
const EMAILS: Record<string, (name: string) => { subject: string; text: string }> = { watcher: watcherEmail, ...(STORE_APPS && { stores: storesEmail }) };
const ONE_OFF = "This is a one-off note from me. If you'd rather not get emails like this, reply and say so.";

const args = process.argv.slice(2);
const which = args[0] ?? "";
const make = EMAILS[which];
const db = createAdminClient();

/** Every terms and marketing choice, oldest first, a page at a time: the API hands out 1,000 rows a request whatever .limit() says,
 *  and a cut list would lose the newest rows, the ones where someone turned tips off (W5). */
async function everyConsent() {
  const rows: { user_id: string; kind: string; granted: boolean }[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("consents").select("user_id, kind, granted").in("kind", ["terms", "marketing"])
      .order("created_at", { ascending: true }).order("id").range(from, from + 999);
    if (error) return { data: rows, error };
    rows.push(...data);
    if (data.length < 1000) return { data: rows, error: null };
  }
}

async function main() {
  if (!make) throw new Error(`Which email? One of: ${Object.keys(EMAILS).join(", ")}`);
  const to = args.includes("--to") ? args[args.indexOf("--to") + 1]?.toLowerCase() : null;
  const [users, consents, profiles] = await Promise.all([
    everyUser(db),
    everyConsent(),
    db.from("profiles").select("user_id, display_name"),
  ]);
  if (users.error) throw users.error;
  if (consents.error) throw consents.error;
  if (profiles.error) throw profiles.error;
  const agreed = new Set<string>();
  const tips = new Map<string, boolean>();                       // rows come oldest first, so the latest choice wins
  for (const c of consents.data) c.kind === "terms" ? agreed.add(c.user_id) : tips.set(c.user_id, c.granted);
  const names = new Map(profiles.data.map((p) => [p.user_id, p.display_name ?? ""]));

  // ponytail: who already got it is a local file, so a second run from another computer would send again; a table
  // when emails are sent from more than this PC.
  mkdirSync(".tmp/announce", { recursive: true });
  const log = `.tmp/announce/${which}.sent.txt`;
  const done = new Set(existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);

  const people = users.data.users.filter((u) => u.email).map((u) => ({ id: u.id, email: u.email!.toLowerCase(), name: names.get(u.id) ?? "" }));
  const first = (name: string) => name.trim().split(/\s+/)[0];   // "Hi Sam," not the full name Google gave
  if (to) {
    if (done.has(to)) return console.log(`${to} already got it.`);
    const m = make(first(people.find((p) => p.email === to)?.name ?? ""));
    const id = await sendEmail(to, m.subject, `${m.text}\n\n${ONE_OFF}`);
    appendFileSync(log, `${to}
`);
    return console.log(`Sent to ${to}: ${id}`);
  }
  const yes = people.filter((p) => agreed.has(p.id) && tips.get(p.id) === true);
  const no = people.filter((p) => agreed.has(p.id) && tips.get(p.id) !== true);
  const never = people.filter((p) => !agreed.has(p.id));
  console.log(`${people.length} accounts: ${yes.length} want tips, ${no.length} signed in with tips off, ${never.length} never agreed to the Terms.`);
  for (const p of yes) console.log(`  tips on   ${p.email}${p.name ? ` (${p.name})` : ""}${done.has(p.email) ? " · already sent" : ""}`);
  for (const p of no) console.log(`  tips off  ${p.email}`);
  for (const p of never) console.log(`  no terms  ${p.email}`);
  if (!args.includes("--send")) return console.log("\nNothing sent. Add --send to send to the 'tips on' list.");

  let sent = 0;
  for (const p of yes) {
    if (done.has(p.email)) continue;
    const m = asTip(p.id, make(first(p.name)));                // why they get it, and a link that stops it without signing in
    try {
      const id = await sendEmail(p.email, m.subject, m.text, m.headers);
      appendFileSync(log, `${p.email}\n`);
      sent++;
      console.log(`  sent ${p.email} ${id}`);
    } catch (e) {
      console.log(`  didn't go through: ${p.email}: ${e instanceof Error ? e.message : e}`);
    }
    await new Promise((r) => setTimeout(r, 600));               // Resend allows 2 requests a second
  }
  console.log(`\nSent ${sent} of ${yes.length}.`);
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
