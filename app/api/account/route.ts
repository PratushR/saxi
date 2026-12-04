import { z } from "zod";
import { deleteAccount, OwnerAccount } from "@/lib/account";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getUserId } from "@/lib/supabase/server";

export const maxDuration = 300;                               // a long-time user's recordings go 1,000 at a time

const Body = z.strictObject({ confirm: z.literal("delete") });

/**
 * Settings → Privacy → Delete account → the word "delete" → "Delete everything": the account and all that is in it
 * goes now (lib/account.ts), and this device's sign-in with it. The screen then wipes the device (lib/device.ts).
 */
export async function DELETE(request: Request) {
  const supabase = await createClient();
  const userId = await getUserId(supabase);
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  if (!Body.safeParse(await request.json().catch(() => null)).success) return Response.json({ error: "Type the word delete first" }, { status: 400 });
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
