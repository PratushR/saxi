import { parseCode } from "@/lib/referrals";
import { createAdminClient } from "@/lib/supabase/admin";
import { LoginForm } from "./login-form";
import { plain } from "./plain";

/**
 * Sign up and sign in are one screen. `?error=` is a refusal sent back by /auth/callback. `?ref=` is a friend's code
 * (saxi.me/r/<code>): the proxy keeps it for their first "I agree", and a code we know says so under the name.
 * `?deleted`: they just deleted their account (Settings → Privacy), and the line under the name says it went through.
 */
export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { error, ref, deleted } = await searchParams;
  const code = typeof ref === "string" ? parseCode(ref) : null;
  const known = code ? Boolean((await createAdminClient().from("accounts").select("user_id").eq("referral_code", code).maybeSingle()).data) : false;
  return <LoginForm refused={typeof error === "string" ? plain(error) : ""} invited={known} deleted={deleted !== undefined} />;
}
