import { cookies } from "next/headers";
import { z } from "zod";
import { startTrial } from "@/lib/account";
import { sendEmail, welcomeEmail } from "@/lib/email";
import { TERMS_VERSION } from "@/lib/legal";
import { applyCode } from "@/lib/referrals";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

// Before we start: two required boxes, each its own row (GDPR wants health consent separate from the Terms):
// terms = 18+ and the Terms (Privacy Policy read); ai = explicit consent to the AI reading what they say, health details
// included. The promotional email box is a free choice.
const Agree = z.strictObject({
  version: z.literal(TERMS_VERSION),
  terms: z.literal(true),
  ai: z.literal(true),
  marketing: z.boolean(),
});

// Settings → Privacy: take the AI consent back (or give it again), or change the email choice. As easy as giving it.
const Change = z.strictObject({ ai: z.boolean().optional(), marketing: z.boolean().optional() })
  .refine((b) => b.ai !== undefined || b.marketing !== undefined, "Nothing to change");

async function user() {
  const supabase = await createClient();
  return { supabase, userId: await getUserId(supabase) };
}

/**
 * "I agree": three rows in `consents` with the version shown. The first time ever, the welcome email goes out too
 * (never blocks) and the country is noted (Vercel's IP country), so a breach can be reported to the right regulators.
 * A friend's code that came with their link (the `ref` cookie, lib/supabase/proxy.ts) is used here, after the trial
 * starts. Returns `first`, so the screen knows whether to show onboarding, and `invited`, whether they joined with a code.
 */
export async function POST(request: Request) {
  const { supabase, userId } = await user();
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const body = Agree.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Tick both boxes first" }, { status: 400 });

  const admin = createAdminClient();
  const before = await admin.from("consents").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("kind", "terms");
  if (before.error) return oops("consent", before.error);
  const { version, marketing } = body.data;
  const { error } = await admin.from("consents").insert([
    { user_id: userId, kind: "terms", granted: true, version },
    { user_id: userId, kind: "ai", granted: true, version },
    { user_id: userId, kind: "marketing", granted: marketing, version },
  ]);
  if (error) return oops("consent", error);

  const country = request.headers.get("x-vercel-ip-country");
  if (country && /^[A-Z]{2}$/.test(country)) {
    await admin.from("accounts").update({ country }).eq("user_id", userId).is("country", null);
  }

  const first = before.count === 0;
  // The trial runs from the first agreement, not from the invite (request.html: "your 14 days start when you first
  // sign in"). An address that had an account before gets that account's trial end back (lib/account.ts): no welcome
  // email and no days from a friend's link, which are for someone new.
  const email = first ? (await admin.auth.admin.getUserById(userId)).data.user?.email : undefined;
  const returning = first && (await startTrial(admin, userId, email));
  const jar = await cookies();
  if (first) jar.delete("next");                               // someone new goes on to their first debrief, not to Settings (lib/after-sign-in.ts)
  const ref = jar.get("ref")?.value;
  let invited = false;
  if (ref) {
    jar.delete("ref");
    if (!returning) invited = (await applyCode(admin, userId, ref).catch((e) => { console.error("referral at agreement", e); return null; }))?.ok ?? false;
  }
  if (first && !returning) {
    const { data: profile } = await supabase.from("profiles").select("display_name").maybeSingle();
    if (email) {
      const w = welcomeEmail(profile?.display_name ?? "", invited ? 21 : 14);
      await sendEmail(email, w.subject, w.text).catch((e) => console.error("welcome email", e));
    }
  }
  return Response.json({ first, invited });
}

/** Their current choices: the latest row of each kind. */
export async function GET() {
  const { supabase, userId } = await user();
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const { data, error } = await supabase.from("consents").select("kind, granted").order("created_at", { ascending: false }).limit(50);
  if (error) return oops("consent", error);
  const latest = (kind: string) => data.find((r) => r.kind === kind)?.granted ?? false;
  return Response.json({ ai: latest("ai"), marketing: latest("marketing") });
}

export async function PATCH(request: Request) {
  const { userId } = await user();
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const body = Change.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Bad request" }, { status: 400 });
  const rows = (["ai", "marketing"] as const).filter((k) => body.data[k] !== undefined)
    .map((kind) => ({ user_id: userId, kind, granted: body.data[kind]!, version: TERMS_VERSION }));
  const admin = createAdminClient();
  if (rows.some((r) => r.granted)) {
    // A yes here is a change of mind after "I agree", never a way round it: without a Terms row the AI stays off (W5).
    const terms = await admin.from("consents").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("kind", "terms").eq("granted", true);
    if (terms.error) return oops("consent", terms.error);
    if (!terms.count) return Response.json({ error: "Agree to the Terms first" }, { status: 409 });
  }
  const { error } = await admin.from("consents").insert(rows);
  if (error) return oops("consent", error);
  return Response.json({ ok: true });
}
