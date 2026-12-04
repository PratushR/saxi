import { createHash } from "node:crypto";
import { claimSlot } from "@/lib/request-user";
import { createAdminClient } from "@/lib/supabase/admin";

export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

/** The token of a request from a computer (`Authorization: Bearer <token>`), or null. */
export const bearer = (request: Request) => request.headers.get("authorization")?.match(/^Bearer (\S{32,})$/)?.[1] ?? null;

/** A link code as typed or pasted: capitals and digits only. */
export const cleanCode = (v: unknown) => (typeof v === "string" ? v.toUpperCase().replace(/[^A-Z0-9]/g, "") : "");

/**
 * The settings row of the person a computer belongs to, with the given columns; null for a missing or unknown token.
 * A computer is known by its token's SHA-256: in `pc_links` once its person said yes in the browser (app/link), or in
 * `settings.pc_token_hash` for the owner's PC (tools/link-pc.ts). Used by the watcher's activity and the F9
 * dictation's voice profile. The rest of the request runs as that user (their time zone).
 * `linked: false` leaves the browser-linked computers out: a link is one tap on a page anyone can send (the code is in
 * the address), so its token may upload activity and nothing else. Whatever reads data back takes the owner's own
 * token only (W5).
 * A database problem throws (a 500), never "unknown": a watcher that hears 401 stops watching.
 */
export async function pcOwner(request: Request, columns: string, linked = true) {
  const fill = claimSlot();                                   // before any await, so the caller's context gets it
  const token = bearer(request);
  if (!token) return null;
  const hash = tokenHash(token);
  const db = createAdminClient();
  const link = linked
    ? await db.from("pc_links").select("user_id").eq("token_hash", hash).not("user_id", "is", null).maybeSingle()
    : { data: null, error: null };
  if (link.error) throw link.error;
  const settings = db.from("settings").select(`user_id, timezone, ${columns}`);
  const { data, error } = await (link.data ? settings.eq("user_id", link.data.user_id) : settings.eq("pc_token_hash", hash)).maybeSingle();
  if (error) throw error;
  const row = data as Record<string, unknown> | null;
  if (row) fill({ id: row.user_id as string, tz: row.timezone as string });
  return row;
}

export const unknownPc = () => Response.json({ error: "This computer isn't linked to Saxi. Open Saxi Watcher on it to link it." }, { status: 401 });
