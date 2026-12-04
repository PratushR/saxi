// Trello receipts (BUILD_PLAN Phase 4): a card he moves into a list that counts as done, or marks complete, becomes
// a receipt on the timeline (event 'done', source 'trello'), exactly once per Trello action however often it's
// polled. A read-only key and token, pasted in Settings and kept sealed (lib/integrations.ts).
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { getIntegration, recordSync } from "@/lib/integrations";
import { kept, Told } from "@/lib/oops";
import { localDay } from "@/lib/time";

const API = "https://api.trello.com/1";
const BACKFILL_MS = 7 * 86_400_000;      // a board's first poll looks back a week, so the week's review has its receipts

export type TrelloAuth = { key: string; token: string };
export type BoardConfig = { id: string; name: string; done_lists: string[]; project_id: string | null };
export type TrelloMeta = {
  member: { id: string; username: string; name: string };
  boards: BoardConfig[];                 // the boards he picked, with the lists that count as done
  cursors: Record<string, string>;       // board id → the newest action seen
};

const Member = z.object({ id: z.string(), username: z.string(), fullName: z.string().nullish() });
const Board = z.object({
  id: z.string(), name: z.string(), closed: z.boolean().optional(),
  lists: z.array(z.object({ id: z.string(), name: z.string(), closed: z.boolean().optional() })).optional(),
});
export const Action = z.object({
  id: z.string(),
  type: z.string(),
  date: z.string(),
  idMemberCreator: z.string(),
  data: z.object({
    card: z.object({ id: z.string(), name: z.string().optional(), dueComplete: z.boolean().optional() }).optional(),
    listAfter: z.object({ id: z.string(), name: z.string().optional() }).optional(),
    old: z.record(z.string(), z.unknown()).optional(),
  }).passthrough(),
});
export type Action = z.infer<typeof Action>;

async function call<T>(auth: TrelloAuth, path: string, schema: z.ZodType<T>, params: Record<string, string> = {}): Promise<T> {
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  // The key and token go in a header, so they never sit in a URL or a log line.
  const res = await fetch(url, {
    headers: { Authorization: `OAuth oauth_consumer_key="${auth.key}", oauth_token="${auth.token}"`, accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 401) throw new Told("Trello doesn't accept this key and token. Check both and paste them again in Settings.");
  if (!res.ok) throw new Told(`Trello answered ${res.status}`);
  return schema.parse(await res.json());
}

/** Who the token belongs to: the receipts are his own moves only. */
export const trelloMember = (auth: TrelloAuth) => call(auth, "/members/me", Member, { fields: "username,fullName" });

/** His open boards with their open lists, for Settings. */
export const trelloBoards = (auth: TrelloAuth) =>
  call(auth, "/members/me/boards", z.array(Board), { filter: "open", fields: "name,closed", lists: "open", list_fields: "name,closed" });

/** A board's card updates after `since` (newest first, at most 1000). */
export const trelloActions = (auth: TrelloAuth, boardId: string, since: string) =>
  call(auth, `/boards/${boardId}/actions`, z.array(Action), { filter: "updateCard", since, limit: "1000" });

/** His moves into a done list, and cards he marked complete. */
export function receipts(actions: Action[], memberId: string, doneLists: string[]): Action[] {
  const done = new Set(doneLists);
  return actions.filter((a) => a.type === "updateCard" && a.idMemberCreator === memberId && a.data.card && (
    (a.data.listAfter !== undefined && done.has(a.data.listAfter.id))
    || (a.data.card.dueComplete === true && a.data.old?.dueComplete === false)));
}

/** A receipt as a ledger event; the action id is the idempotency key. */
export function receiptEvent(a: Action, board: BoardConfig) {
  return {
    occurred_on: localDay(new Date(a.date)), occurred_at: a.date, type: "done", text: a.data.card?.name?.trim() || "A Trello card",
    project_id: board.project_id, source: "trello", external_ref: a.id,
    meta: { board: board.name, ...(a.data.listAfter?.name && { list: a.data.listAfter.name }), card: a.data.card?.id },
  };
}

/** The tick's job: null when Trello isn't connected; throws (and counts a failure) when Trello can't be read. */
export async function pollTrello(db: SupabaseClient, userId: string, now = new Date()) {
  const feed = await getIntegration(db, userId, "trello");
  if (!feed) return null;
  const meta = feed.meta as TrelloMeta;
  try {
    const auth = JSON.parse(feed.secret()) as TrelloAuth;
    const cursors = { ...(meta.cursors ?? {}) };
    let logged = 0;
    for (const board of (meta.boards ?? []).filter((b) => b.done_lists.length)) {
      const since = cursors[board.id] ?? new Date(now.getTime() - BACKFILL_MS).toISOString();
      const actions = await trelloActions(auth, board.id, since);
      const rows = receipts(actions, meta.member.id, board.done_lists).map((a) => ({ ...receiptEvent(a, board), user_id: userId }));
      if (rows.length) {
        const { data, error } = await db.from("events").upsert(rows, { onConflict: "user_id,source,external_ref", ignoreDuplicates: true }).select("id");
        if (error) throw error;
        logged += data?.length ?? 0;
      }
      cursors[board.id] = actions.reduce((newest, a) => (a.date > newest ? a.date : newest), since);
    }
    await recordSync(db, userId, "trello", { meta: { ...meta, cursors } });
    return { boards: (meta.boards ?? []).length, receipts: logged };
  } catch (e) {
    await recordSync(db, userId, "trello", { error: kept(e, "Trello didn't answer"), fails: feed.fails }).catch(() => {});
    throw e;
  }
}
