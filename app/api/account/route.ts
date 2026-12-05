import { z } from "zod";
import { deleteAccount, OwnerAccount } from "@/lib/account";
import { revokeAppleSignIn } from "@/lib/apple-signin";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getUserId } from "@/lib/supabase/server";

export const maxDuration = 300;                               // a long-time user's recordings go 1,000 at a time

// apple_code: the iPhone app only, for an account that signs in with Apple: the one-time code from one more Apple
// sign-in, made right before this call.
const Body = z.strictObject({ confirm: z.literal("delete"), apple_code: z.string().min(1).max(2000).optional() });

/**
 * Settings → Privacy → Delete account → the word "delete" → "Delete everything": the account and all that is in it
 * goes now (lib/account.ts), and this device's sign-in with it. The screen then wipes the device (lib/device.ts).
 * With `apple_code`, Apple's link to the account is ended first (App Store guideline 5.1.1(v)). Apple not answering
 * never keeps someone from deleting their account: the account goes anyway, and the log says the link stayed.
 */
export async function DELETE(request: Request) {
  const supabase = await createClient();
  const userId = await getUserId(supabase);
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Type the word delete first" }, { status: 400 });
  if (body.data.apple_code) await revokeAppleSignIn(body.data.apple_code).catch((e) => console.error("account delete: Apple's link not ended", userId, e));
  try {
    await deleteAccount(createAdminClient(), userId);
  } catch (e) {
    if (e instanceof OwnerAccount) return Response.json({ error: "The owner's account can't be deleted here." }, { status: 403 });
    console.error("account delete", e);
    return Response.json({ error: "That didn't go through. Try again in a minute, or email hello@saxi.me." }, { status: 502 });
  }
  await supabase.auth.signOut({ scope: "local" }).catch(() => {});
  return Response.json({ ok: true });
}
