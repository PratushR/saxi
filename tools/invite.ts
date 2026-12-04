// Invite-only early access (DEPLOY_PLAN 4b): read the requests from saxi.me/request and let people in one by one, while
// public sign-up stays closed. Letting someone in makes their account (the sign-up trigger gives it a trial, restarted
// at their first agreement), marks the request and emails the invite.
// Run: npx tsx --env-file=.env tools/invite.ts                     waiting requests, newest first
//      npx tsx --env-file=.env tools/invite.ts a@b.com c@d.com     let them in (also works for emails that never asked)
//      npx tsx --env-file=.env tools/invite.ts --decline a@b.com   close a request without an email
//      npx tsx --env-file=.env tools/invite.ts --all                every request, invited and declined too
import { inviteEmail, sendEmail } from "@/lib/email";
import { createAdminClient, everyUser } from "@/lib/supabase/admin";

type Request = { name: string; email: string; pain: string; role: string | null; tools: string | null; source: string | null; status: string; created_at: string };

const db = createAdminClient();
const args = process.argv.slice(2);

async function list(all: boolean) {
  let q = db.from("access_requests").select("name, email, pain, role, tools, source, status, created_at").order("created_at", { ascending: false });
  if (!all) q = q.eq("status", "new");
  const { data, error } = await q;
  if (error) throw error;
  const rows = (data ?? []) as Request[];
  if (!rows.length) return console.log(all ? "No requests yet." : "No requests waiting.");
  for (const r of rows) {
    console.log(`\n${r.created_at.slice(0, 10)} · ${r.name} <${r.email}>${all ? ` · ${r.status}` : ""}`);
    console.log(`  ${[r.role, r.tools && `uses ${r.tools}`, r.source && `from ${r.source}`].filter(Boolean).join(" · ") || "-"}`);
    console.log(`  "${r.pain}"`);
  }
  console.log(`\n${rows.length} ${all ? "in all" : "waiting"}. Let someone in: npx tsx --env-file=.env tools/invite.ts <email>`);
}

async function existing(email: string) {
  const { data, error } = await everyUser(db);
  if (error) throw error;
  return data.users.find((u) => u.email?.toLowerCase() === email) ?? null;
}

async function invite(email: string) {
  const { data: req } = await db.from("access_requests").select("name").eq("email", email).maybeSingle();
  const name = req?.name?.split(/\s+/)[0] ?? "";
  if (!(await existing(email))) {
    const made = await db.auth.admin.createUser({ email, email_confirm: true, user_metadata: req?.name ? { full_name: req.name } : {} });
    if (made.error) throw made.error;
  }
  const m = inviteEmail(name);
  await sendEmail(email, m.subject, m.text);
  if (req) {
    const { error } = await db.from("access_requests").update({ status: "invited", invited_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("email", email);
    if (error) throw error;
  }
  console.log(`Invited ${email}${req ? "" : " (no request on file)"}: account ready, email sent.`);
}

async function decline(email: string) {
  const { data, error } = await db.from("access_requests").update({ status: "declined", updated_at: new Date().toISOString() }).eq("email", email).select("email");
  if (error) throw error;
  console.log(data?.length ? `Closed the request from ${email} (no email sent).` : `No request from ${email}.`);
}

async function main() {
  const emails = args.filter((a) => !a.startsWith("--")).map((a) => a.trim().toLowerCase());
  if (!emails.length) return list(args.includes("--all"));
  for (const e of emails) {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) { console.log(`Skipped "${e}": not an email.`); continue; }
    await (args.includes("--decline") ? decline(e) : invite(e));
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
