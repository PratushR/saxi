// Deleting an account (saxi.me/delete-account; DEPLOY_PLAN §3.1). Asked for in Settings → Privacy, or by email and
// carried out with tools/delete-account.ts. The order matters: the plan is cancelled first (someone who is gone must
// never be charged again; if Dodo doesn't answer, nothing is deleted; a plan from the iPhone app is Apple's to
// cancel, by the person, and the screen and the email say so), then the recordings (Storage doesn't go with
// the account), then what is kept by email address, then the account, which takes every table's rows with it.
// One thing outlives the account for 12 months: where its trial ended, under a scrambled code of the email address
// (`past_trials`), so the same address signing up again gets that end back, not a second trial (W5, D3).
// ponytail: an address with a "+tag", or another address on the same domain, is a different address and gets a new
// trial; and a returning person can still type a friend's code in their first week. Fold those in if it is ever used.
import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { billingMode, dodo, Subscription, SubscriptionList } from "@/lib/billing/dodo";
import { person } from "@/lib/billing/notify";
import { accountDeletedEmail, sendEmail } from "@/lib/email";

/** The owner's account runs the night tools and the admin work: it isn't deleted from the app. */
export class OwnerAccount extends Error {}

const CHARGING = ["active", "on_hold", "past_due", "paused"];
const DAY = 86_400_000;
export const TRIAL_DAYS = 14;
const KEEP_PAST_TRIAL_DAYS = 365;

/**
 * What stands for an email address in `past_trials`: the same for the same address, impossible to turn back into it,
 * and impossible to match without the server's secret. Null without that secret (nothing is kept then).
 * The secret is CRON_SECRET: changing it makes the kept codes match nobody, so returning people get a new trial.
 */
export function emailCode(email: string): string | null {
  const secret = process.env.CRON_SECRET;
  return secret ? createHmac("sha256", secret).update(`past-trial:${email.trim().toLowerCase()}`).digest("hex") : null;
}

/**
 * The first "I agree" starts the trial: 14 days from now, or, when this address had an account that was deleted in the
 * last 12 months, wherever that account's trial ended. Accounts without a trial clock (the owner's) stay without one.
 * True when the address is a returning one.
 */
export async function startTrial(db: SupabaseClient, userId: string, email: string | undefined, now = new Date()): Promise<boolean> {
  const code = email ? emailCode(email) : null;
  let past: string | null = null;
  if (code) {
    const r = await db.from("past_trials").select("trial_ends_at").eq("email_code", code)
      .gt("deleted_at", new Date(now.getTime() - KEEP_PAST_TRIAL_DAYS * DAY).toISOString()).maybeSingle();
    if (r.error) console.error("past trial", r.error.message);   // the lookup is down: a new trial, never a blocked sign-up
    past = (r.data?.trial_ends_at as string | undefined) ?? null;
  }
  const set = await db.from("accounts").update({ trial_ends_at: past ?? new Date(now.getTime() + TRIAL_DAYS * DAY).toISOString() })
    .eq("user_id", userId).not("trial_ends_at", "is", null);
  if (set.error) console.error("trial start", set.error.message);
  return past !== null;
}

/** The tick's daily cleanup: the codes of accounts deleted more than 12 months ago go. */
export const forgetPastTrials = (db: SupabaseClient, now: Date) =>
  db.from("past_trials").delete().lt("deleted_at", new Date(now.getTime() - KEEP_PAST_TRIAL_DAYS * DAY).toISOString());
const BY_EMAIL = ["contact_messages", "access_requests", "waitlist"];

/** Removes every file under a folder of the recordings bucket, folders inside it too. Returns how many went. */
export async function emptyFolder(db: SupabaseClient, path: string, depth = 0): Promise<number> {
  let n = 0;
  for (let round = 0; round < 1000; round++) {
    const page = await db.storage.from("audio").list(path, { limit: 1000 });
    if (page.error) throw page.error;
    if (!page.data.length) return n;
    const folders = page.data.filter((f) => f.id === null);   // Storage lists a folder as an entry without an id
    const files = page.data.filter((f) => f.id !== null).map((f) => `${path}/${f.name}`);
    if (depth < 5) for (const d of folders) n += await emptyFolder(db, `${path}/${d.name}`, depth + 1);
    if (files.length) {
      const gone = await db.storage.from("audio").remove(files);
      if (gone.error) throw gone.error;
      if (!gone.data.length) throw new Error("the recordings could not be removed");
      n += gone.data.length;
    } else if (!folders.length || depth >= 5) return n;
  }
  throw new Error("the recordings could not be removed");
}

export async function deleteAccount(db: SupabaseClient, userId: string, now = new Date()): Promise<{ email: string; recordings: number; plans: number }> {
  const [who, admin, account] = await Promise.all([
    person(db, userId),
    db.from("user_roles").select("role").eq("user_id", userId).eq("role", "admin").maybeSingle(),
    db.from("accounts").select("dodo_customer_id, trial_ends_at").eq("user_id", userId).maybeSingle(),
  ]);
  if (admin.error ?? account.error) throw admin.error ?? account.error;
  const apple = await db.from("entitlements").select("subscription_id").eq("user_id", userId).eq("source", "apple").eq("status", "active").eq("cancel_at_period_end", false);
  if (apple.error) throw apple.error;
  if (admin.data) throw new OwnerAccount();

  // Dodo is asked, not Saxi's own rows: a plan Saxi hasn't heard of yet (a webhook on its way) is cancelled too.
  let plans = 0;
  const mode = billingMode();
  const customer = account.data?.dodo_customer_id as string | null | undefined;
  if (customer && mode !== "off") {
    const list = await dodo(mode, "GET", `/subscriptions?customer_id=${encodeURIComponent(customer)}&page_size=100`, SubscriptionList);
    for (const s of list.items.filter((x) => CHARGING.includes(x.status))) {
      await dodo(mode, "PATCH", `/subscriptions/${encodeURIComponent(s.subscription_id)}`, Subscription, { status: "cancelled" });
      plans++;
    }
  }

  let recordings = await emptyFolder(db, userId);

  // Rows that don't hang off the account: the site's forms and the old waitlist (by email, stored in lower case),
  // and the day's usage counters.
  for (const table of BY_EMAIL) {
    const r = await db.from(table).delete().eq("email", who.email.toLowerCase());
    if (r.error) throw r.error;
  }
  const counters = await db.from("usage_counters").delete().like("key", `user:${userId}:%`);
  if (counters.error) throw counters.error;

  // Where the trial ended, for a new account with this address (startTrial). Never in the way of deleting.
  const code = emailCode(who.email);
  const trial = account.data?.trial_ends_at as string | null | undefined;
  if (code && trial) {
    const kept = await db.from("past_trials").upsert({ email_code: code, trial_ends_at: trial, deleted_at: now.toISOString() });
    if (kept.error) console.error("account deleted: past trial not kept", kept.error.message);
  }

  const gone = await db.auth.admin.deleteUser(userId);
  if (gone.error) throw gone.error;
  // Once more: another device may have saved a recording while this ran. What arrives even later (a login token
  // lives up to an hour) goes with the daily cleanup (lib/tick/run.ts, orphan_audio).
  recordings += await emptyFolder(db, userId).catch((e) => { console.error("account deleted: second sweep", e); return 0; });

  const m = accountDeletedEmail(who.name, plans > 0, apple.data.length > 0);
  await sendEmail(who.email, m.subject, m.text, undefined, true).catch((e) => console.error("account deleted email", e));
  // The record of the deletion lives outside the database on purpose: a restored backup brings the account back, and
  // the database's own list of deletions would be rolled back with it.
  await sendEmail("hello@saxi.me", `Account deleted: ${userId}`, [
    `Deleted at ${now.toISOString()}: ${recordings} recordings, ${plans} plans cancelled at Dodo.`,
    ...(apple.data.length ? [`An Apple plan was still renewing (${apple.data.map((a) => String(a.subscription_id)).join(", ")}). Only they can cancel it; the email told them how.`] : []),
    "If a backup from before this moment is ever restored, delete it again:",
    `npx tsx --env-file=.env tools/delete-account.ts --id ${userId} --send`,
  ].join("\n"), undefined, true).catch((e) => console.error("account deleted record", e));
  return { email: who.email, recordings, plans };
}
