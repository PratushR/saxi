// Who a prompt is about: {{name}} (first name from their profile) and {{about}} (what they wrote about themselves in
// Settings), for the current user (lib/request-user.ts). Tools and evals run as the owner: OWNER_NAME / OWNER_ABOUT.
import { currentUser } from "@/lib/request-user";
import { createAdminClient } from "@/lib/supabase/admin";

export type Person = { name: string; about: string };

const TTL_MS = 5 * 60_000;                                    // a changed name reaches prompts within 5 minutes
const known = new Map<string, { at: number; who: Person }>();

export const firstName = (display: string | null | undefined) => (display ?? "").trim().split(/\s+/)[0] ?? "";

export async function currentPerson(): Promise<Person> {
  const id = currentUser()?.id;
  if (!id) return { name: process.env.OWNER_NAME || "the user", about: process.env.OWNER_ABOUT ?? "" };
  const hit = known.get(id);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.who;
  const db = createAdminClient();
  const [profile, settings] = await Promise.all([
    db.from("profiles").select("display_name").eq("user_id", id).maybeSingle(),
    db.from("settings").select("about").eq("user_id", id).maybeSingle(),
  ]);
  const who = { name: firstName(profile.data?.display_name) || "the user", about: settings.data?.about ?? "" };
  known.set(id, { at: Date.now(), who });
  return who;
}
