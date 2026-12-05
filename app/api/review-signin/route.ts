import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { oops } from "@/lib/oops";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { hashIp } from "@/lib/usage";

// The app stores' reviewers' way in (the login form sends their code here; the account: tools/review-account.ts).
// A reviewer, or a store's test robot, can't receive a sign-in code and doesn't get past the bot check (seen in an
// Android emulator, 2026-12-05). So one account, NEXT_PUBLIC_REVIEW_EMAIL, takes a fixed six-digit code, REVIEW_CODE,
// and this route signs it in: a sign-in link made with the server's key, never mailed, used at once.
// Six digits can be guessed, so guesses are few: 10 an hour from one address and 200 a day in all, at which trying
// every code takes 13 years. Without both settings, as on anyone else's copy: 404.
const Body = z.strictObject({ code: z.string().regex(/^\d{6}$/) });
const NO = "That code didn't work. Check it, or ask for a new one.";

export async function POST(request: Request) {
  const email = process.env.NEXT_PUBLIC_REVIEW_EMAIL?.toLowerCase();
  const code = process.env.REVIEW_CODE;
  if (!email || !code) return new Response("Not found", { status: 404 });
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: NO }, { status: 400 });

  const db = createAdminClient();
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const now = new Date().toISOString();
  for (const [key, bucket, cap] of [[`ip:${hashIp(ip)}:review`, now.slice(0, 13), 10], ["review-signin", now.slice(0, 10), 200]] as const) {
    const room = await db.rpc("take_quota", { p_key: key, p_bucket: bucket, p_amount: 1, p_cap: cap });
    if (room.error) return oops("review-signin", room.error);
    if (room.data !== true) return Response.json({ error: "Too many tries from here. Wait an hour." }, { status: 429 });
  }
  const [given, right] = [Buffer.from(body.data.code), Buffer.from(code)];
  if (given.length !== right.length || !timingSafeEqual(given, right)) return Response.json({ error: NO }, { status: 401 });

  const link = await db.auth.admin.generateLink({ type: "magiclink", email });
  if (link.error) return oops("review-signin", link.error);
  const { error } = await (await createClient()).auth.verifyOtp({ type: "email", token_hash: link.data.properties.hashed_token });
  if (error) return oops("review-signin", error);
  return Response.json({ ok: true });
}
