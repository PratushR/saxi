// Feeds (the calendar, Trello): their sealed secret, sync state and health. Server only (service role), because
// the integrations table is closed to the browser.
import type { SupabaseClient } from "@supabase/supabase-js";
import { seal, unseal } from "@/lib/crypto";

export type Provider = "calendar" | "trello";
export type Integration = {
  provider: Provider; meta: Record<string, unknown>; fails: number; error: string | null; last_synced_at: string | null; created_at: string; updated_at: string;
};

/** 3 syncs in a row that didn't go through raise the banner; capture never waits on a feed. */
export const DOWN_AFTER = 3;
export const isDown = (i: Pick<Integration, "fails">) => i.fails >= DOWN_AFTER;

const COLUMNS = "provider, meta, fails, error, last_synced_at, created_at, updated_at";

export async function getIntegration(db: SupabaseClient, userId: string, provider: Provider) {
  const { data, error } = await db.from("integrations").select(`${COLUMNS}, secret_ciphertext`)
    .eq("user_id", userId).eq("provider", provider).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const { secret_ciphertext, ...rest } = data as Integration & { secret_ciphertext: string };
  return { ...rest, secret: () => unseal(secret_ciphertext) };
}

/** Every feed's health, without secrets: what Settings and the banner read. */
export async function listIntegrations(db: SupabaseClient, userId: string): Promise<Integration[]> {
  const { data, error } = await db.from("integrations").select(COLUMNS).eq("user_id", userId);
  if (error) throw error;
  return (data ?? []) as Integration[];
}

/** Connect (or reconnect): the secret sealed, health reset. */
export async function saveIntegration(db: SupabaseClient, userId: string, provider: Provider, secret: string, meta: Record<string, unknown>) {
  const now = new Date().toISOString();
  const { error } = await db.from("integrations").upsert({
    user_id: userId, provider, secret_ciphertext: seal(secret), meta, fails: 0, error: null, last_synced_at: now, updated_at: now,
  }, { onConflict: "user_id,provider" });
  if (error) throw error;
}

export async function updateMeta(db: SupabaseClient, userId: string, provider: Provider, meta: Record<string, unknown>) {
  const { error } = await db.from("integrations").update({ meta, updated_at: new Date().toISOString() })
    .eq("user_id", userId).eq("provider", provider);
  if (error) throw error;
}

export async function recordSync(db: SupabaseClient, userId: string, provider: Provider, outcome: { meta: Record<string, unknown> } | { error: string; fails: number }) {
  const now = new Date().toISOString();
  const patch = "error" in outcome
    ? { fails: outcome.fails + 1, error: outcome.error.slice(0, 500), updated_at: now }
    : { fails: 0, error: null, meta: outcome.meta, last_synced_at: now, updated_at: now };
  const { error } = await db.from("integrations").update(patch).eq("user_id", userId).eq("provider", provider);
  if (error) throw error;
}

export async function removeIntegration(db: SupabaseClient, userId: string, provider: Provider) {
  const { error } = await db.from("integrations").delete().eq("user_id", userId).eq("provider", provider);
  if (error) throw error;
}
