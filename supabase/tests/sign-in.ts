import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Signs `client` in as the owner with a magic link minted by the admin client (no email is sent). Test files
 * run in parallel and a new link voids the previous one, so a link another file just replaced is retried.
 */
export async function signInAsOwner(admin: SupabaseClient, client: SupabaseClient) {
  for (let attempt = 1; ; attempt++) {
    const link = await admin.auth.admin.generateLink({ type: "magiclink", email: process.env.ALLOWED_EMAIL! });
    if (link.error) throw link.error;
    const { error } = await client.auth.verifyOtp({ type: "email", token_hash: link.data.properties.hashed_token });
    if (!error) return;
    if (attempt === 4 || !/invalid or has expired/i.test(error.message)) throw error;
    await new Promise((r) => setTimeout(r, 300 + Math.random() * 700));
  }
}
