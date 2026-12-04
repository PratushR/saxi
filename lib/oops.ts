// What an API route tells the caller when something breaks (W5, finding 9 of the 2026-11-14 review).
// Database and provider messages name tables, columns, models and quota: they go to the server log, never to the caller.
import { currentUser } from "@/lib/request-user";

/** An error whose message was written for the person and is safe to show them. */
export class Told extends Error {}

/** The message when it was written for the person, else a fixed line. */
export const told = (e: unknown, otherwise = "That didn't go through.") => (e instanceof Told ? e.message : otherwise);

/**
 * What to keep of an error in a row its person can read (entries.error, job_runs.error, a feed's error): the whole
 * message for the owner, who reads it in Settings → System; a plain line for everyone else. The caller logs the rest.
 */
export const kept = (e: unknown, otherwise?: string) =>
  currentUser()?.owner ? (e instanceof Error ? e.message : String((e as { message?: string } | null)?.message ?? e)) : told(e, otherwise);

/** Logs the real error and answers with a fixed line (or the message, when it was written for the person). */
export function oops(what: string, e: unknown, status = 500, otherwise?: string) {
  if (!(e instanceof Told)) console.error(what, e instanceof Error ? e.message : (e as { message?: string } | null)?.message ?? e);
  return Response.json({ error: told(e, otherwise) }, { status });
}
