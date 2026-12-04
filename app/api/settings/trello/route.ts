import { z } from "zod";
import { getIntegration, removeIntegration, saveIntegration, updateMeta } from "@/lib/integrations";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getUserId } from "@/lib/supabase/server";
import { trelloBoards, trelloMember, type TrelloAuth, type TrelloMeta } from "@/lib/trello";
import { Told, told } from "@/lib/oops";

export const maxDuration = 60;

const why = (e: unknown) => { if (!(e instanceof Told)) console.error("settings/trello", e); return told(e, "Trello didn't answer"); };
async function owner() {
  return getUserId(await createClient());
}

const Connect = z.strictObject({
  key: z.string().trim().regex(/^[0-9a-f]{32}$/i, "The API key is 32 letters and digits"),
  token: z.string().trim().regex(/^[A-Za-z0-9]{32,256}$/, "The token is a long run of letters and digits"),
});

/** Connect: the key and token are checked against Trello (who they belong to), then kept sealed. */
export async function POST(request: Request) {
  const userId = await owner();
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const body = Connect.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: body.error.issues[0]?.message ?? "Bad request" }, { status: 400 });
  try {
    const me = await trelloMember(body.data);
    const meta: TrelloMeta = { member: { id: me.id, username: me.username, name: me.fullName ?? me.username }, boards: [], cursors: {} };
    await saveIntegration(createAdminClient(), userId, "trello", JSON.stringify(body.data), meta);
    return Response.json({ member: meta.member });
  } catch (e) {
    return Response.json({ error: why(e) }, { status: 400 });
  }
}

/** His open boards with their lists, for picking boards and the lists that count as done. */
export async function GET() {
  const userId = await owner();
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const feed = await getIntegration(createAdminClient(), userId, "trello");
  if (!feed) return Response.json({ error: "Trello isn't connected" }, { status: 404 });
  try {
    const boards = await trelloBoards(JSON.parse(feed.secret()) as TrelloAuth);
    return Response.json({ boards: boards.map((b) => ({ id: b.id, name: b.name, lists: (b.lists ?? []).filter((l) => !l.closed).map((l) => ({ id: l.id, name: l.name })) })) });
  } catch (e) {
    return Response.json({ error: why(e) }, { status: 502 });
  }
}

const Boards = z.strictObject({
  boards: z.array(z.strictObject({
    id: z.string().regex(/^[0-9a-f]{24}$/i), name: z.string().max(200),
    done_lists: z.array(z.string().regex(/^[0-9a-f]{24}$/i)).max(50), project_id: z.uuid().nullable(),
  })).max(50),
});

/** Which boards to watch, which of their lists count as done, and the project each board's receipts go to. */
export async function PATCH(request: Request) {
  const userId = await owner();
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const body = Boards.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: body.error.issues[0]?.message ?? "Bad request" }, { status: 400 });
  const db = createAdminClient();
  const feed = await getIntegration(db, userId, "trello");
  if (!feed) return Response.json({ error: "Trello isn't connected" }, { status: 404 });
  const meta = feed.meta as TrelloMeta;
  // A board's receipts are written with the server key under this project id: only a project of theirs is kept (W5).
  const wanted = [...new Set(body.data.boards.map((b) => b.project_id).filter((p): p is string => Boolean(p)))];
  const own = wanted.length ? await db.from("projects").select("id").eq("user_id", userId).in("id", wanted) : { data: [], error: null };
  if (own.error) return Response.json({ error: why(own.error) }, { status: 500 });
  const theirs = new Set((own.data ?? []).map((p) => p.id as string));
  body.data.boards = body.data.boards.map((b) => ({ ...b, project_id: b.project_id && theirs.has(b.project_id) ? b.project_id : null }));
  const keep = new Set(body.data.boards.map((b) => b.id));
  const cursors = Object.fromEntries(Object.entries(meta.cursors ?? {}).filter(([id]) => keep.has(id)));
  await updateMeta(db, userId, "trello", { ...meta, boards: body.data.boards, cursors });
  return Response.json({ boards: body.data.boards });
}

/** Disconnect: the key, token and board choices go; receipts already on the timeline stay. */
export async function DELETE() {
  const userId = await owner();
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  await removeIntegration(createAdminClient(), userId, "trello");
  return Response.json({ ok: true });
}
