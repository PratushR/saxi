// Emails about a person's plan, each sent once (`email_sends`: one row per user and key).
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendEmail } from "@/lib/email";

export type Mail = { subject: string; text: string; headers?: Record<string, string> };

/** Who to write to: their sign-in email and the name they go by. */
export async function person(db: SupabaseClient, userId: string): Promise<{ email: string; name: string }> {
  const [user, profile] = await Promise.all([
    db.auth.admin.getUserById(userId),
    db.from("profiles").select("display_name").eq("user_id", userId).maybeSingle(),
  ]);
  const email = user.data.user?.email;
  if (!email) throw new Error("no email address");
  return { email, name: profile.data?.display_name ?? "" };
}

/**
 * Sends `build(name)` to the user unless an email with this key already went to them. The key is claimed first, so
 * two ticks can't both send; a send that doesn't go through frees it for the next try. True = sent now.
 */
export async function sendOnce(db: SupabaseClient, userId: string, key: string, build: (name: string) => Mail, at = new Date()): Promise<boolean> {
  const claim = await db.from("email_sends").insert({ user_id: userId, key, sent_at: at.toISOString() });
  if (claim.error) {
    if (claim.error.code === "23505") return false;             // already sent
    throw claim.error;
  }
  try {
    const who = await person(db, userId);
    const m = build(who.name);
    await sendEmail(who.email, m.subject, m.text, m.headers);
    return true;
  } catch (e) {
    await db.from("email_sends").delete().eq("user_id", userId).eq("key", key);
    throw e;
  }
}
