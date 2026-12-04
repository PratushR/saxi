import { randomInt } from "node:crypto";
import { z } from "zod";
import { after } from "next/server";
import { person } from "@/lib/billing/notify";
import { computerLinkedEmail, sendEmail } from "@/lib/email";
import { TERMS_VERSION } from "@/lib/legal";
import { bearer, cleanCode, tokenHash } from "@/lib/pc-token";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getUserId } from "@/lib/supabase/server";
import { hashIp } from "@/lib/usage";
import { oops } from "@/lib/oops";

// Linking a computer's watcher to an account (desktop/saxi-watcher.py `link`; the table: migration pc_links).
//   POST    from the watcher, no sign-in: { token_hash, device, os } → { code }. The token never leaves the computer.
//   PUT     signed in: { code } → the computer is theirs; a "watcher" consent row. → { device }
//   GET     signed in: their computers → { computers: [{ id, device, os }] }
//   DELETE  signed in ?id=…: removes one of theirs · or from the watcher (Bearer token): removes itself.
// A request nobody says yes to goes after 15 minutes.

const WAIT_MS = 15 * 60_000;
const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";            // no I, O, 0, 1: the code may be read off one screen and typed on another
const newCode = () => Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join("");

const Ask = z.strictObject({
  token_hash: z.string().regex(/^[0-9a-f]{64}$/),
  device: z.string().trim().min(1).max(80),
  os: z.enum(["windows", "mac", "linux"]),
});

const bad = (error: string, status = 400) => Response.json({ error }, { status });
const waitingSince = () => new Date(Date.now() - WAIT_MS).toISOString();

export async function POST(request: Request) {
  const body = Ask.safeParse(await request.json().catch(() => null));
  if (!body.success) return bad("Send { token_hash, device, os }");
  const db = createAdminClient();
  // Anyone can call this: 20 an hour per address, 5 waiting per address, 2,000 waiting in all.
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const hour = new Date().toISOString().slice(0, 13);
  const quota = await db.rpc("take_quota", { p_key: `ip:${hashIp(ip)}:link`, p_bucket: hour, p_amount: 1, p_cap: 20 });
  if (quota.error) return oops("pc/link", quota.error);
  if (quota.data !== true) return bad("Too many tries from here. Wait an hour.", 429);
  await db.from("pc_links").delete().is("user_id", null).lt("created_at", waitingSince());
  const [waiting, mine] = await Promise.all([
    db.from("pc_links").select("id", { count: "exact", head: true }).is("user_id", null),
    db.from("pc_links").select("id", { count: "exact", head: true }).is("user_id", null).eq("ip_hash", hashIp(ip)),
  ]);
  if ((mine.count ?? 0) >= 5) return bad("A few computers from here are already waiting to be linked. Finish one in the browser, or wait 15 minutes.", 429);
  if ((waiting.count ?? 0) >= 2000) return bad("Saxi is busy linking computers. Try again in a few minutes.", 429);
  const code = newCode();
  const { error } = await db.from("pc_links").insert({ ...body.data, code, ip_hash: hashIp(ip) });
  if (error) return error.code === "23505" ? bad("Try again.", 409) : oops("pc/link", error);
  return Response.json({ code });
}

export async function PUT(request: Request) {
  const userId = await getUserId(await createClient());
  if (!userId) return bad("Sign in first", 401);
  const code = cleanCode(((await request.json().catch(() => null)) as { code?: unknown } | null)?.code);
  if (code.length !== 8) return bad("That code isn't waiting any more. Open Saxi Watcher on your computer again.", 404);
  const db = createAdminClient();
  const tries = await db.rpc("take_quota", { p_key: `user:${userId}:link`, p_bucket: new Date().toISOString().slice(0, 13), p_amount: 1, p_cap: 20 });
  if (tries.error) return oops("pc/link", tries.error);
  if (tries.data !== true) return bad("Too many tries. Wait an hour.", 429);
  const { data, error } = await db.from("pc_links").update({ user_id: userId, linked_at: new Date().toISOString() })
    .eq("code", code).is("user_id", null).gt("created_at", waitingSince()).select("device").maybeSingle();
  if (error) return oops("pc/link", error);
  if (!data) return bad("That code isn't waiting any more. Open Saxi Watcher on your computer again.", 404);
  const consent = await db.from("consents").insert({ user_id: userId, kind: "watcher", granted: true, version: TERMS_VERSION });
  if (consent.error) {
    // No record of the yes, no link: the computer goes back to waiting, and pressing again tries both again.
    await db.from("pc_links").update({ user_id: null, linked_at: null }).eq("code", code).eq("user_id", userId);
    return oops("pc/link", consent.error);
  }
  // The yes is one tap on a page whose address someone else could have sent: the account's owner hears about every link.
  after(async () => {
    try {
      const who = await person(db, userId);
      const m = computerLinkedEmail(who.name, data.device);
      await sendEmail(who.email, m.subject, m.text, undefined, true);
    } catch (e) {
      console.error("pc/link email", e instanceof Error ? e.message : e);
    }
  });
  return Response.json({ device: data.device });
}

export async function GET() {
  const userId = await getUserId(await createClient());
  if (!userId) return bad("Sign in first", 401);
  const { data, error } = await createAdminClient().from("pc_links").select("id, device, os").eq("user_id", userId).order("linked_at");
  if (error) return oops("pc/link", error);
  return Response.json({ computers: data });
}

export async function DELETE(request: Request) {
  const db = createAdminClient();
  const token = bearer(request);
  if (token) {                                                 // the watcher's own goodbye (uninstall)
    const { error } = await db.from("pc_links").delete().eq("token_hash", tokenHash(token));
    return error ? oops("pc/link", error) : Response.json({ ok: true });
  }
  const userId = await getUserId(await createClient());
  if (!userId) return bad("Sign in first", 401);
  const id = z.uuid().safeParse(new URL(request.url).searchParams.get("id"));
  if (!id.success) return bad("Which computer?");
  const { error } = await db.from("pc_links").delete().eq("id", id.data).eq("user_id", userId);
  return error ? oops("pc/link", error) : Response.json({ ok: true });
}
