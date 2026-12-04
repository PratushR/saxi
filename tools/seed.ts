// A new copy of Saxi, after the migrations have run: makes the owner's account (ALLOWED_EMAIL; sign-up can stay
// closed), their settings row and the admin role, and puts the two values the database's own scheduled job reads into
// Vault: `cron_secret` (CRON_SECRET) and `app_url` (SITE_URL), so the 15-minute tick calls this copy and no other.
// Safe to run again: what is already there is left alone, and the two Vault values are set to what .env says.
// Run: npx tsx --env-file=.env tools/seed.ts            the account and the two Vault values
//      npx tsx --env-file=.env tools/seed.ts --demo     also a few made-up projects to try things with
//      npx tsx --env-file=.env tools/seed.ts --local    a local Supabase (`supabase start`): the account only. Vault is
//                                                       left alone: nothing calls a local database's 15-minute job
import { createAdminClient, getOwnerId } from "../lib/supabase/admin";

const DEMO: { name: string; kind: "client" | "internal" | "personal"; aliases: string[] }[] = [
  { name: "Northwind GTM pipeline", kind: "client", aliases: ["Northwind", "Northwind Traders", "lead enrichment"] },
  { name: "Newsletter", kind: "internal", aliases: ["weekly letter", "the letter"] },
  { name: "Invoicing", kind: "internal", aliases: ["invoice generator", "invoices"] },
  { name: "Office space search", kind: "personal", aliases: ["new office", "rental"] },
];

const need = (k: string) => { const v = process.env[k]?.trim(); if (!v) throw new Error(`${k} must be set in .env`); return v; };

/** One statement through Supabase's Management API: Vault has no door in the app's own API. */
async function sql(query: string) {
  const ref = new URL(need("NEXT_PUBLIC_SUPABASE_URL")).host.split(".")[0];
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${need("SUPABASE_ACCESS_TOKEN")}`, "content-type": "application/json" },
    body: JSON.stringify({ query }),
  });
  if (!res.ok) throw new Error(`Vault: ${res.status} ${(await res.text()).slice(0, 300)}`);
}

/** Sets a Vault secret by name, new or not. The values are checked before they go into the statement. */
const vault = (name: "cron_secret" | "app_url", value: string) => sql(`do $$ declare v uuid; begin
  select id into v from vault.secrets where name = '${name}';
  if v is null then perform vault.create_secret('${value}', '${name}'); else perform vault.update_secret(v, '${value}'); end if;
end $$;`);

async function main() {
  const local = process.argv.includes("--local");
  const app = local ? "" : new URL(need("SITE_URL")).origin;     // throws on anything that isn't an address
  const secret = local ? "" : need("CRON_SECRET");
  if (!local && !/^[A-Za-z0-9_-]{32,}$/.test(secret)) throw new Error("CRON_SECRET must be 32 or more letters, digits, - or _ (32 random bytes as hex)");

  const admin = createAdminClient();
  const userId = await getOwnerId(admin);

  const settings = await admin.from("settings").upsert({ user_id: userId }, { onConflict: "user_id", ignoreDuplicates: true });
  if (settings.error) throw settings.error;

  // The first account of a new database is its admin: the tick knows the owner by this role (no daily caps).
  const admins = await admin.from("user_roles").select("user_id").eq("role", "admin");
  if (admins.error) throw admins.error;
  if (!admins.data.length) {
    const role = await admin.from("user_roles").insert({ user_id: userId, role: "admin" });
    if (role.error) throw role.error;
  }

  if (!local) {
    await vault("cron_secret", secret);
    await vault("app_url", app);
  }

  let added = 0;
  if (process.argv.includes("--demo")) {
    const { data: existing, error } = await admin.from("projects").select("name").eq("user_id", userId);
    if (error) throw error;
    const have = new Set(existing.map((p) => p.name.toLowerCase()));
    const missing = DEMO.filter((p) => !have.has(p.name.toLowerCase())).map((p) => ({ ...p, user_id: userId }));
    if (missing.length) {
      const ins = await admin.from("projects").insert(missing);
      if (ins.error) throw ins.error;
    }
    added = missing.length;
  }
  console.log(`owner ${userId}: account, settings and admin role ok · ${local ? "Vault left alone (--local)" : `the tick calls ${app}/api/cron/tick`}${added ? ` · ${added} demo projects added` : ""}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
