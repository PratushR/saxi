// Sign-in cookies for the owner, for tools that drive the running app (ui-shots, smoke-timer).
// A magic link minted with the service role (no email is sent), verified through @supabase/ssr so the
// cookies are exactly what the app reads.
import { createServerClient } from "@supabase/ssr";
import { createAdminClient } from "@/lib/supabase/admin";

export async function ownerCookies(email = process.env.ALLOWED_EMAIL!): Promise<{ name: string; value: string }[]> {
  const link = await createAdminClient().auth.admin.generateLink({ type: "magiclink", email });
  if (link.error) throw link.error;
  let jar: { name: string; value: string }[] = [];
  const ssr = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: { getAll: () => jar, setAll: (c) => { jar = c.map(({ name, value }) => ({ name, value })); } },
  });
  const { error } = await ssr.auth.verifyOtp({ type: "email", token_hash: link.data.properties.hashed_token });
  if (error) throw error;
  return jar;
}
