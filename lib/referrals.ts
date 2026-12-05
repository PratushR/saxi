// Referrals in days (docs/DEPLOY_PLAN.md §3.6, W3). A friend who joins with someone's link or code gets 7 more days
// (a 21-day trial). Whoever invited them gets 7 days once the friend has recorded or written something, and 30 when
// the friend's first payment has stayed paid for 14 days. Two rewards, on purpose (2026-11-21): a third, for the
// friend opening Saxi on 5 of their first 7 days, made the offer hard to say in one line and was dropped.
// Free time stops at a year banked (cash past that comes later). Each reward is a `credits` row, claimed before its
// days land, so none lands twice. Server code and tools only.
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { envOfRow, extendApple, flagApple, syncApple } from "@/lib/billing/apple";
import { flag, requeueWaiting, syncSubscription } from "@/lib/billing/apply";
import { billingMode, dodo } from "@/lib/billing/dodo";
import { sendOnce } from "@/lib/billing/notify";
import type { Access } from "@/lib/billing/plans";
import { referralEmail } from "@/lib/email";
import { asUser } from "@/lib/request-user";
import { localDay, longDay } from "@/lib/time";

const DAY = 86_400_000;
export const FRIEND_DAYS = 7;
export const REWARDS = { joined: 7, paid: 30 } as const;
export const CODE_DAYS = 7;                                    // a code can be added up to 7 days after the first "I agree"
export const BANK_DAYS = 365;
const KEPT_DAYS = 14;                                          // a first payment counts once its 14 days to withdraw are over

export type Reason = "invited" | keyof typeof REWARDS;
export type Landed = { days: number; landed: "trial" | "comp" | "dodo" | "apple" | "capped"; until: Date | null };
export type Applied = { ok: true; until: Date | null } | { ok: false; error: string };

/** The code in what someone typed or pasted: the code alone, or a link that carries it (saxi.me/r/…, ?ref=…). */
export function parseCode(input: string): string | null {
  const s = input.trim().toLowerCase();
  return (/(?:\/r\/|[?&]ref=)([0-9a-f]{8})(?![0-9a-z])/.exec(s) ?? /^([0-9a-f]{8})$/.exec(s))?.[1] ?? null;
}

/** One mailbox however it's written: case, a +tag, and Gmail's dots. A code from your own mailbox doesn't count. */
export function mailbox(email: string): string {
  const [local = "", domain = ""] = email.trim().toLowerCase().split("@");
  const gmail = domain === "gmail.com" || domain === "googlemail.com";
  const name = local.split("+")[0];
  return `${gmail ? name.replace(/\./g, "") : name}@${gmail ? "gmail.com" : domain}`;
}

/** How many of `days` fit under a year banked, for access until `until` (epoch seconds). */
export function fitDays(days: number, until: number, now: Date): number {
  const banked = Math.max(0, until * 1000 - now.getTime());
  return Math.max(0, Math.min(days, Math.floor((BANK_DAYS * DAY - banked) / DAY)));
}

/**
 * Adds free days where this person's access runs from now:
 *  - a Dodo plan that renews: its next charge moves `days` later (Dodo's next_billing_date), so a charge is skipped;
 *  - an Apple plan that renews: the same, through Apple (twice a year per person at most; past that, free time);
 *  - a trial still running with nothing after it: the trial's end moves (its emails follow it);
 *  - otherwise (free time, an ended trial or plan, a payment that didn't go through): free time from the later of now
 *    and the current end.
 * Once days have landed it doesn't throw: what follows (re-reading the plan, waiting recordings) only logs.
 */
export async function grantDays(db: SupabaseClient, userId: string, days: number, why: string, now = new Date()): Promise<Landed> {
  const got = await db.rpc("access_for", { p_user: userId });
  if (got.error) throw got.error;
  const access = got.data as Access;
  if (access.until === null) return { days: 0, landed: "capped", until: null };       // no end (the owner)
  const n = fitDays(days, access.until, now);
  if (!n) return { days: 0, landed: "capped", until: new Date(access.until * 1000) };

  const mode = billingMode();
  if (mode !== "off") {
    // Not a plan ended by a refund or dispute (void_renews_at): moving its date would read as "a later period was paid"
    // and hand the access back (W5). Those days land as free time below.
    const plan = await db.from("entitlements").select("subscription_id, renews_at").eq("user_id", userId).eq("source", "dodo")
      .eq("status", "active").is("void_renews_at", null).not("renews_at", "is", null).order("renews_at", { ascending: false }).limit(1).maybeSingle();
    if (plan.error) throw plan.error;
    if (plan.data) {
      const sub = plan.data.subscription_id as string;
      const next = new Date(Date.parse(plan.data.renews_at as string) + n * DAY);
      // ponytail: a reply lost after Dodo made the move frees the claim, and the next tick moves it again (in their
      // favour); keep the target date on the credit if that ever matters.
      const res = await dodo(mode, "PATCH", `/subscriptions/${encodeURIComponent(sub)}`, z.unknown(), { next_billing_date: next.toISOString() });
      const moved = (res as { next_billing_date?: unknown } | null)?.next_billing_date;
      if (typeof moved !== "string" || Math.abs(Date.parse(moved) - next.getTime()) > 60_000) {
        await flag(mode, "referral days: check a next payment", [`Subscription ${sub} was asked to move its next payment to ${next.toISOString()} (${n} free days); Dodo answered ${String(moved)}.`,
          "Look at it in Dodo → Subscriptions. If the date didn't move, give the days by hand: tools/comp.ts."]);
      }
      await syncSubscription(db, mode, sub).catch((e) => console.error("referral: plan not re-read", e));   // the daily check reads it again too
      return { days: n, landed: "dodo", until: next };
    }
    const apple = await db.from("entitlements").select("subscription_id, note").eq("user_id", userId).eq("source", "apple")
      .eq("status", "active").eq("cancel_at_period_end", false).order("renews_at", { ascending: false }).limit(1).maybeSingle();
    if (apple.error) throw apple.error;
    if (apple.data) {
      const sub = apple.data.subscription_id as string;
      const env = envOfRow(apple.data.note as string | null);
      const next = await extendApple(env, sub, n, crypto.randomUUID());
      if (next) {
        await syncApple(db, env, sub).catch((e) => console.error("referral: Apple plan not re-read", e));   // the daily check reads it again too
        return { days: n, landed: "apple", until: next };
      }
      // Apple said no (its two a year are used): the days land as free time below, which only counts once the plan ends.
      await flagApple(env, "referral days: a next payment wasn't moved", [`User ${userId}, Apple subscription ${sub}: ${n} free days were due.`,
        "They landed as free time after the paid period, so they only show if the plan ends. Nothing more can be done from here: Apple allows two moves a year."]);
    }
  }

  const ended = access.until * 1000 <= now.getTime();
  if (access.state === "trial" && !ended) {
    const moved = await db.rpc("add_trial_days", { p_user: userId, p_days: n });
    if (moved.error) throw moved.error;
    if (moved.data) return { days: n, landed: "trial", until: new Date(moved.data as string) };
  }
  const until = new Date(Math.max(now.getTime(), access.until * 1000) + n * DAY);
  const { error } = await db.from("entitlements").insert({ user_id: userId, source: "comp", ends_at: until.toISOString(), note: why });
  if (error) throw error;
  if (ended) await requeueWaiting(db, userId);
  return { days: n, landed: "comp", until };
}

const WHY: Record<Reason, string> = {
  invited: "Joined with a friend's code",
  joined: "A friend you invited started",
  paid: "A friend you invited chose a plan",
};

/** One reward, once: its `credits` row is claimed first (one per friend and reason); a claim whose days didn't land is freed for the next try. Null: it landed before. */
async function reward(db: SupabaseClient, userId: string, friendId: string, reason: Reason, now: Date): Promise<Landed | null> {
  const claim = await db.from("credits").insert({ user_id: userId, friend_id: friendId, reason, days: 0 }).select("id").single();
  if (claim.error) {
    if (claim.error.code === "23505") return null;
    throw claim.error;
  }
  let got: Landed;
  try {
    got = await grantDays(db, userId, reason === "invited" ? FRIEND_DAYS : REWARDS[reason], WHY[reason], now);
  } catch (e) {
    await db.from("credits").delete().eq("id", claim.data.id);
    throw e;
  }
  const { error } = await db.from("credits").update({ days: got.days, landed: got.landed }).eq("id", claim.data.id);
  if (error) console.error("referral: credit not updated", error.message);
  return got;
}

const same = (a?: string | null, b?: string | null) => Boolean(a && b && mailbox(a) === mailbox(b));

/**
 * A friend's code: from their link (the `ref` cookie, at "I agree"), or typed in onboarding or Settings → Invite.
 * Guards: a code we know, not their own (the same account or mailbox), not the code of someone they invited (two
 * people can't each be the other's referrer), one referrer per person, within 7 days of their first "I agree". Then
 * their own 7 days land.
 */
export async function applyCode(db: SupabaseClient, friendId: string, input: string, now = new Date()): Promise<Applied> {
  const no = (error: string): Applied => ({ ok: false, error });
  const code = parseCode(input);
  if (!code) return no("That code doesn't look right. It has 8 letters and numbers.");
  const [me, them, first] = await Promise.all([
    db.from("accounts").select("referred_by").eq("user_id", friendId).single(),
    db.from("accounts").select("user_id, referred_by").eq("referral_code", code).maybeSingle(),
    db.from("consents").select("created_at").eq("user_id", friendId).eq("kind", "terms").order("created_at").limit(1),
  ]);
  const error = me.error ?? them.error ?? first.error;
  if (error) throw error;
  if (me.data?.referred_by) return no("You've already joined with a friend's code.");
  if (!them.data) return no("We don't know that code. Check it with the friend who sent it.");
  const since = first.data?.[0]?.created_at as string | undefined;
  if (since && now.getTime() - Date.parse(since) > CODE_DAYS * DAY) return no("A code can be added in your first 7 days.");
  const referrer = them.data.user_id as string;
  const [a, b] = await Promise.all([db.auth.admin.getUserById(friendId), db.auth.admin.getUserById(referrer)]);
  if (referrer === friendId || same(a.data.user?.email, b.data.user?.email)) return no("That's your own code. Share it with a friend instead.");
  if (them.data.referred_by === friendId) return no("This friend joined with your code, so theirs can't be added to yours.");
  const set = await db.from("accounts").update({ referred_by: referrer }).eq("user_id", friendId).is("referred_by", null).select("user_id").maybeSingle();
  if (set.error) throw set.error;
  if (!set.data) return no("You've already joined with a friend's code.");
  try {
    return { ok: true, until: (await reward(db, friendId, friendId, "invited", now))?.until ?? null };
  } catch (e) {
    console.error("referral: friend's days wait for the tick", e);            // referralCheck lands them
    return { ok: true, until: null };
  }
}

/** What earns the person who invited a friend. Each is checked by the tick until it lands. */
const EARNED: Record<keyof typeof REWARDS, (db: SupabaseClient, id: string, now: Date) => Promise<boolean>> = {
  /** The friend's email is confirmed (Google and email codes both confirm it) and they've recorded or written something. */
  async joined(db, id) {
    const [e, n] = await Promise.all([
      db.from("entries").select("id", { count: "exact", head: true }).eq("user_id", id),
      db.from("notes").select("id", { count: "exact", head: true }).eq("user_id", id),
    ]);
    if (e.error ?? n.error) throw e.error ?? n.error;
    if (!e.count && !n.count) return false;
    const u = await db.auth.admin.getUserById(id);
    if (u.error) throw u.error;
    return Boolean(u.data.user?.email_confirmed_at);
  },
  /** A plan whose first charge is 14 days old and wasn't refunded, disputed or withdrawn from. */
  async paid(db, id, now) {
    const plans = await db.from("entitlements").select("subscription_id").eq("user_id", id).in("source", ["dodo", "apple"]).is("void_renews_at", null)
      .lte("first_paid_at", new Date(now.getTime() - KEPT_DAYS * DAY).toISOString());
    if (plans.error) throw plans.error;
    for (const p of plans.data ?? []) {
      const gone = await db.from("email_sends").select("key").eq("user_id", id).eq("key", `withdrawal:${p.subscription_id}`).maybeSingle();
      if (gone.error) throw gone.error;
      if (!gone.data) return true;
    }
    return false;
  },
};

/**
 * The tick's job for someone who joined with a code (run as them, in their zone): whatever their referrer has earned
 * since lands, once each, with an email to the referrer. Also lands the friend's own days if joining was cut off.
 * Null: nothing new.
 */
export async function referralCheck(db: SupabaseClient, friendId: string, now = new Date()) {
  const [account, credits] = await Promise.all([
    db.from("accounts").select("referred_by").eq("user_id", friendId).maybeSingle(),
    db.from("credits").select("reason").eq("friend_id", friendId),
  ]);
  const error = account.error ?? credits.error;
  if (error) throw error;
  const referrer = account.data?.referred_by as string | null | undefined;
  if (!referrer) return null;
  const have = new Set((credits.data ?? []).map((r) => r.reason as Reason));
  const landed: Partial<Record<Reason, number>> = {};
  if (!have.has("invited")) {
    const got = await reward(db, friendId, friendId, "invited", now);
    if (got) landed.invited = got.days;
  }
  for (const reason of ["joined", "paid"] as const) {
    if (have.has(reason) || !(await EARNED[reason](db, friendId, now))) continue;
    const got = await reward(db, referrer, friendId, reason, now);
    if (!got) continue;
    landed[reason] = got.days;
    if (!got.days || !got.until) continue;                                   // capped: a year is banked already
    const until = got.until;
    await asUser(referrer, () => sendOnce(db, referrer, `credit:${friendId}:${reason}`,
      (name) => referralEmail(name, reason, got.days, longDay(localDay(until)), got.landed === "dodo")))
      .catch((e) => console.error("referral email", e));
  }
  return Object.keys(landed).length ? landed : null;
}
