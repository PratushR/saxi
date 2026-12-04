// An account deletion asked for by email (saxi.me/delete-account: "Email hello@saxi.me … Delete my account"), or one
// to repeat after a backup was restored. Carries it out with lib/account.ts, the same steps as Settings → Privacy →
// Delete account: a Dodo plan is cancelled, recordings and every row go, the person gets an email.
//   npx tsx --env-file=.env tools/delete-account.ts <email>           what the account holds; deletes nothing
//   npx tsx --env-file=.env tools/delete-account.ts <email> --send    delete it (can't be undone)
//   npx tsx --env-file=.env tools/delete-account.ts --id <user id> --send
// Check first that the request came from the account's own address.
import { deleteAccount, OwnerAccount } from "@/lib/account";
import { createAdminClient, everyUser } from "@/lib/supabase/admin";

const db = createAdminClient();
const args = process.argv.slice(2);
const idArg = args.includes("--id") ? args[args.indexOf("--id") + 1] : undefined;
const email = args.find((a) => !a.startsWith("--") && a !== idArg)?.toLowerCase();
const send = args.includes("--send");

async function main() {
  if (!email && !idArg) throw new Error("whose? tools/delete-account.ts <email> [--send]   or   --id <user id> [--send]");
  let id = idArg;
  if (!id) {
    const { data, error } = await everyUser(db);
    if (error) throw error;
    id = data.users.find((u) => u.email?.toLowerCase() === email)?.id;
  }
  const user = id ? (await db.auth.admin.getUserById(id)).data.user : null;
  if (!user) return console.log(`No account for ${email ?? idArg}. Nothing to delete.`);
  const count = async (table: string) => (await db.from(table).select("*", { count: "exact", head: true }).eq("user_id", user.id)).count ?? 0;
  const [notes, entries, items, sessions, plans] = await Promise.all([
    count("notes"), count("entries"), count("items"), count("time_sessions"),
    db.from("entitlements").select("plan, status").eq("user_id", user.id).eq("source", "dodo"),
  ]);
  console.log(`${user.email} · ${user.id} · signed up ${user.created_at.slice(0, 10)} · last sign-in ${user.last_sign_in_at?.slice(0, 10) ?? "never"}`);
  console.log(`${notes} notes, ${entries} recordings and typed entries, ${items} tasks, ${sessions} timer sessions; plans: ${plans.data?.map((p) => `${p.plan} ${p.status}`).join(", ") || "none"}`);
  if (!send) return console.log("Nothing deleted. Add --send to delete all of it for good; they get an email saying so.");
  try {
    const done = await deleteAccount(db, user.id);
    console.log(`Deleted: the account, ${done.recordings} recordings in Storage, ${done.plans} plans cancelled at Dodo. They were emailed.`);
  } catch (e) {
    if (e instanceof OwnerAccount) return console.log("That is the owner's account (admin). Not deleted.");
    throw e;
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
