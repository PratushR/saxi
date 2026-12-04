// Every Gemini call goes through spend() (lib/ai/gemini.ts), so two rules live here:
// - AI consent: a person's AI work runs only while their latest "ai" consent is a yes (the Before we start screen;
//   withdrawn in Settings → Privacy). Capture keeps saving; the AI work waits. Work with no user (tools, evals) is exempt.
// - Read & export mode (W1, only while BILLING_MODE is live): after a trial or plan has ended, the AI waits for a plan.
//   Notes, tasks, the timer and recording keep working; what's recorded meanwhile is read once they subscribe.
// - Daily caps per user and per IP, so one account (or one person with many) can't run up the bill. The owner is exempt.
import { createHash } from "node:crypto";
import { billingOpen } from "@/lib/billing/dodo";
import { hasAccess, type Access } from "@/lib/billing/plans";
import { Told } from "@/lib/oops";
import { currentUser } from "@/lib/request-user";
import { createAdminClient } from "@/lib/supabase/admin";

export type UsageKind = "ai" | "stt";

// ponytail: one cap for everyone; per-plan caps (trial lower, paid higher) when payments land (W1).
// A heavy day for the owner: ~100 filings of PC activity, a few debriefs, a dozen voice notes.
export const DAILY_CAPS: Record<UsageKind, number> = { ai: 400, stt: 150 };
const PER_IP = 3;                                             // a household or office shares an address

export class UsageCapError extends Told {
  constructor(kind: UsageKind) {
    super(`Daily ${kind === "stt" ? "recording" : "AI"} limit reached; it resets tomorrow (UTC)`);
  }
}

/** Thrown when the person has withdrawn consent to Saxi's AI reading their words. Never falls back to another model. */
export class AiPausedError extends Told {
  constructor() {
    super("Saxi's AI is paused. Turn it back on in Settings → Privacy");
  }
}

/** The words a recording keeps while it waits for a plan; lib/billing/apply.ts finds them by this to try again. */
export const ACCESS_ENDED = "Saxi's AI is waiting for a plan. Choose one in Settings → Plan";

/** Thrown when the trial or plan has ended. An AiPausedError, so it is handled the same everywhere: no other model, the audio stays, Retry. */
export class AccessEndedError extends AiPausedError {
  constructor() {
    super();
    this.message = ACCESS_ENDED;
  }
}

/**
 * What a per-address cap counts as one address: an IPv4 address, or the first half of an IPv6 one (its /64). One home
 * or phone line holds a whole /64, and stepping through it would otherwise step around every such cap.
 */
export function ipBlock(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip;       // IPv4, also when written inside an IPv6 one (::ffff:1.2.3.4)
  const [head, tail] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":");
}

export const hashIp = (ip: string) => createHash("sha256").update(`${ipBlock(ip)}|${process.env.CRON_SECRET ?? ""}`).digest("hex").slice(0, 32);

/**
 * Counts one call for the current user (and their IP); throws UsageCapError past the day's cap.
 * `units`: how many ordinary calls this one is worth. The caps count calls, and the text and audio a person can put
 * into one have no natural limit (their rows are theirs to write), so a very large call counts as several (W5).
 */
export async function spend(kind: UsageKind, units = 1) {
  const u = currentUser();
  if (!u?.id) return;
  const db = createAdminClient();
  const live = billingOpen();
  if (u.aiOk === undefined || (live && u.accessOk === undefined)) {   // once per request or tick job
    const [consent, access] = await Promise.all([
      u.aiOk === undefined
        ? db.from("consents").select("granted").eq("user_id", u.id).eq("kind", "ai").order("created_at", { ascending: false }).limit(1).maybeSingle()
        : null,
      live && u.accessOk === undefined ? db.rpc("access_for", { p_user: u.id }) : null,
    ]);
    if (consent?.error) throw consent.error;
    if (access?.error) throw access.error;
    if (consent) u.aiOk = consent.data?.granted === true;
    if (access) u.accessOk = hasAccess(access.data as Access, new Date());
  }
  if (!u.aiOk) throw new AiPausedError();
  if (u.accessOk === false) throw new AccessEndedError();
  if (u.owner) return;
  const day = new Date().toISOString().slice(0, 10);
  const take = async (key: string, cap: number) => {
    const { data, error } = await db.rpc("take_quota", { p_key: key, p_bucket: day, p_amount: Math.max(1, Math.ceil(units)), p_cap: cap });
    if (error) throw error;
    return data === true;
  };
  // Theirs first, the address's only if that passed: someone past their own cap can't use up a shared address's (W5).
  if (!(await take(`user:${u.id}:${kind}`, DAILY_CAPS[kind]))) throw new UsageCapError(kind);
  if (u.ip && !(await take(`ip:${hashIp(u.ip)}:${kind}`, DAILY_CAPS[kind] * PER_IP))) throw new UsageCapError(kind);
}
