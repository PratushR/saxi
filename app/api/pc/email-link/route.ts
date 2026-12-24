import { person } from "@/lib/billing/notify";
import { sendEmail, watcherLinkEmail } from "@/lib/email";
import { oops } from "@/lib/oops";
import { createAdminClient } from "@/lib/supabase/admin";
import { getUserId } from "@/lib/supabase/server";

// "Email me the link" (app/time/tracking.tsx): Saxi Watcher goes on a computer, and the person asking is on their
// phone. The request carries nothing: the link goes to the account's own address and can't be sent anywhere else.
const PER_DAY = 3;

/** Sends it. → { to }: the address it went to. */
export async function POST() {
  const userId = await getUserId();
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const db = createAdminClient();
  const room = await db.rpc("take_quota", { p_key: `user:${userId}:watcher-link`, p_bucket: new Date().toISOString().slice(0, 10), p_amount: 1, p_cap: PER_DAY });
  if (room.error) return oops("pc/email-link", room.error);
  if (room.data !== true) return Response.json({ error: "That's 3 tries today. If no email came, open saxi.me/watcher on your computer." }, { status: 429 });
  try {
    const who = await person(db, userId);
    const m = watcherLinkEmail(who.name);
    await sendEmail(who.email, m.subject, m.text);
    return Response.json({ to: who.email });
  } catch (e) {
    return oops("pc/email-link", e);
  }
}
