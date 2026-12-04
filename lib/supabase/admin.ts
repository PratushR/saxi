import type { User } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";

/** In the Claude Code cloud routine the key is a network secret: the proxy adds the real `apikey` and
 *  `Authorization` headers to requests that carry none, so the placeholder must never be sent. */
const PROXY_KEY = "proxy-injected";
const withoutKey: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.delete("apikey");
  headers.delete("Authorization");
  return fetch(input, { ...init, headers });
};

/** Service-role client: bypasses RLS. Server code and tools only; always set user_id explicitly. */
export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(key === PROXY_KEY && { global: { fetch: withoutKey } }),
  });
}

/** Every account, 1,000 at a time: listUsers alone stops at its first page, newest first (W5). Same shape as listUsers. */
export async function everyUser(admin = createAdminClient()) {
  const users: User[] = [];
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) return { data: { users }, error };
    users.push(...data.users);
    if (data.users.length < 1000) return { data: { users }, error: null };
  }
}

/** The owner (ALLOWED_EMAIL): the admin in user_roles with that email. A database with no admin yet (a fresh one,
 *  tools/seed.ts) falls back to finding the email among the users, and creates the owner if missing. */
export async function getOwnerId(admin = createAdminClient()): Promise<string> {
  const email = process.env.ALLOWED_EMAIL?.toLowerCase();
  if (!email) throw new Error("ALLOWED_EMAIL must be set");
  // Not listUsers: it reads one page of 1,000, newest first, so the owner drops off it after 1,000 sign-ups.
  const admins = await admin.from("user_roles").select("user_id").eq("role", "admin");
  if (admins.error) throw admins.error;
  for (const { user_id } of admins.data) {
    const user = await admin.auth.admin.getUserById(user_id);
    if (user.data.user?.email?.toLowerCase() === email) return user_id;
  }
  if (admins.data.length) throw new Error("No admin has the email in ALLOWED_EMAIL");
  const find = async () => {
    const { data, error } = await everyUser(admin);
    if (error) throw error;
    return data.users.find((u) => u.email?.toLowerCase() === email)?.id;
  };
  const existing = await find();
  if (existing) return existing;
  const created = await admin.auth.admin.createUser({ email, email_confirm: true });
  if (!created.error) return created.data.user.id;
  // Two callers at once on a new database (test files run side by side): the other one's account is the owner.
  const theirs = await find();
  if (theirs) return theirs;
  throw created.error;
}
