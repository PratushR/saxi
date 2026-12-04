import { z } from "zod";
import { applyCode, CODE_DAYS } from "@/lib/referrals";
import { createAdminClient } from "@/lib/supabase/admin";
import { getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

/**
 * Settings → Invite (DEPLOY_PLAN §3.6): their link, how many friends joined with it, the days it has earned, and
 * whether they can still add a friend's code (no code yet, within 7 days of their first "I agree").
 */
export async function GET() {
  const userId = await getUserId();
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const db = createAdminClient();
  const [account, friends, credits, first] = await Promise.all([
    db.from("accounts").select("referral_code, referred_by").eq("user_id", userId).single(),
    db.from("accounts").select("user_id", { count: "exact", head: true }).eq("referred_by", userId),
    db.from("credits").select("days").eq("user_id", userId).neq("reason", "invited"),
    db.from("consents").select("created_at").eq("user_id", userId).eq("kind", "terms").order("created_at").limit(1),
  ]);
  const error = account.error ?? friends.error ?? credits.error ?? first.error;
  if (error || !account.data) return oops("invite", error ?? "no account row");
  const since = first.data?.[0]?.created_at as string | undefined;
  return Response.json({
    link: `https://saxi.me/r/${account.data.referral_code}`,
    friends: friends.count ?? 0,
    days: (credits.data ?? []).reduce((n, c) => n + (c.days as number), 0),
    can_add: !account.data.referred_by && (!since || Date.now() - Date.parse(since) <= CODE_DAYS * 86_400_000),
  });
}

const Body = z.strictObject({ code: z.string().min(1).max(300) });

/** "Have an invite code?": a friend's code or link. 200 with the new end of their access, or 400 with why not. */
export async function POST(request: Request) {
  const userId = await getUserId();
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Type or paste the code first" }, { status: 400 });
  const done = await applyCode(createAdminClient(), userId, body.data.code);
  if (!done.ok) return Response.json({ error: done.error }, { status: 400 });
  return Response.json({ until: done.until?.toISOString() ?? null });
}
