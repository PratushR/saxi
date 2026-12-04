// Who the current server work is for: the signed-in user of a request (getUserId fills it from the login token) or the
// user a tick job runs for (withUser). lib/time reads the zone from here; lib/ai reads whether it's the owner.
import { AsyncLocalStorage } from "node:async_hooks";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { setZoneSource } from "@/lib/time";

export type RequestUser = { id?: string; tz?: string; owner?: boolean; ip?: string; aiOk?: boolean; accessOk?: boolean };   // aiOk, accessOk: lib/usage.ts

// Routes and the tick: one slot per request or job. A slot filled after an `await` inside a helper never reaches the
// caller, so getUserId claims it synchronously first and fills it later (tested 2026-11-10, Node 24).
const store = new AsyncLocalStorage<RequestUser>();
// Server components: React's cache() is one object per render, which also reaches child components; outside a render
// it makes a new object each call, so it is only a fallback.
const renderSlot = cache((): RequestUser => ({}));

export function currentUser(): RequestUser | undefined {
  const s = store.getStore();
  if (s?.id) return s;
  const r = renderSlot();
  return r.id ? r : s;
}

setZoneSource(() => currentUser()?.tz);

/** Claim this request's slot. Call before the first await of the function that learns the user; fill it after. */
export function claimSlot(): (u: RequestUser) => void {
  let slot = store.getStore();
  if (!slot) store.enterWith((slot = {}));
  const render = renderSlot();
  return (u) => {
    Object.assign(slot, u);
    Object.assign(render, u);
  };
}

/** Run background work (the tick) as a user, in their zone. */
export function withUser<T>(u: RequestUser, fn: () => Promise<T>): Promise<T> {
  return store.run({ ...u }, fn);
}

export const isOwnerEmail = (email: unknown) =>
  typeof email === "string" && email.toLowerCase() === process.env.ALLOWED_EMAIL?.toLowerCase();

/**
 * Background work for one user (a route's after(), the PC's uploads, tools): runs as them, so their zone, AI consent
 * and daily caps apply whoever started it, without relying on Next carrying the request's context into after()
 * (it does, 16.4) or on the caller having filled every field (the PC's token knew the user, not that it's the owner).
 */
export async function asUser<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const now = currentUser();
  if (now?.id === userId && now.owner !== undefined) return fn();
  const db = createAdminClient();
  const [settings, admin] = await Promise.all([
    db.from("settings").select("timezone").eq("user_id", userId).maybeSingle(),
    db.from("user_roles").select("user_id").eq("user_id", userId).eq("role", "admin").maybeSingle(),
  ]);
  if (settings.error) throw settings.error;
  if (admin.error) throw admin.error;
  return withUser({ id: userId, tz: settings.data?.timezone ?? undefined, owner: Boolean(admin.data) }, fn);
}
