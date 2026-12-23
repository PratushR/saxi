// The tips Saxi sends by itself (lib/lifecycle.ts; copy in lib/email.ts): read them, or get them in an inbox.
//   npx tsx --env-file=.env tools/lifecycle.ts                 prints every email as it goes out
//   npx tsx --env-file=.env tools/lifecycle.ts --to a@b.com    sends each one to that account's address (9 emails)
// They go to nobody until LIFECYCLE_EMAILS=on is set in Vercel (Production) and the app is deployed again.
import { featureEmail, quietEmail, sendEmail, weekEmail } from "@/lib/email";
import { asTip, FEATURES } from "@/lib/lifecycle";
import { createAdminClient, everyUser } from "@/lib/supabase/admin";

const to = process.argv.includes("--to") ? process.argv[process.argv.indexOf("--to") + 1]?.toLowerCase() : undefined;

async function main() {
  let id = "00000000-0000-0000-0000-000000000000";            // printed only: a link for nobody
  let name = "Maya";
  if (to) {
    const db = createAdminClient();
    const { data, error } = await everyUser(db);
    if (error) throw error;
    const user = data.users.find((u) => u.email?.toLowerCase() === to);
    if (!user) throw new Error(`no account for ${to}: the link that stops the emails is made for an account`);
    id = user.id;
    name = (await db.from("profiles").select("display_name").eq("user_id", id).maybeSingle()).data?.display_name ?? "";
  }
  const all = [
    ...FEATURES.map((f, i) => ({ when: `Day ${i + 1} at the earliest (skipped if they already use it)`, mail: featureEmail(f, name) })),
    { when: "The morning after a weekly review they didn't open", mail: weekEmail(name, "Monday 16 November to Sunday 22 November", "14 done across 4 projects · 11h 20m tracked", { wins: 3, moved: 2, decisions: 1, ideas: 0 }, 3) },
    { when: "Once, after 7 days without a recording, note, session or task", mail: quietEmail(name) },
  ].map((x) => ({ when: x.when, mail: asTip(id, x.mail) }));
  for (const { when, mail } of all) {
    if (to) {
      await sendEmail(to, mail.subject, mail.text, mail.headers);
      console.log(`sent: ${mail.subject}`);
    } else {
      console.log(`${"=".repeat(78)}\nWHEN: ${when}\nSUBJECT: ${mail.subject}\n\n${mail.text}\n`);
    }
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
