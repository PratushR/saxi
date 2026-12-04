import { z } from "zod";
import { fetchIcs, storeCalendar } from "@/lib/calendar/sync";
import { removeIntegration, saveIntegration } from "@/lib/integrations";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

export const maxDuration = 60;

const Body = z.strictObject({ address: z.string().trim().min(10).max(2000) });

/**
 * Connect the calendar: his secret iCal address is read once right here (so a wrong one says so at once), its events
 * stored, and the address kept sealed for the tick's syncs every 15 minutes.
 */
export async function POST(request: Request) {
  const userId = await getUserId(await createClient());
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Paste the calendar's secret address" }, { status: 400 });
  const address = body.data.address.replace(/^webcal:/i, "https:");
  const db = createAdminClient();
  // Each try makes the server fetch and read a feed of up to 15 MB: 10 an hour is plenty for pasting the right address (W5).
  const room = await db.rpc("take_quota", { p_key: `user:${userId}:calendar`, p_bucket: new Date().toISOString().slice(0, 13), p_amount: 1, p_cap: 10 });
  if (room.error) return oops("settings/calendar", room.error);
  if (room.data !== true) return Response.json({ error: "That's a lot of tries. Wait an hour, then paste the address again." }, { status: 429 });
  try {
    const result = await storeCalendar(db, userId, address, await fetchIcs(address));
    await saveIntegration(db, userId, "calendar", address, { name: result.name, events: result.events });
    return Response.json(result);
  } catch (e) {
    return oops("settings/calendar", e, 400, "That calendar couldn't be read");
  }
}

/** Disconnect: the address and the cached events go; meetings already on the timeline stay there. */
export async function DELETE() {
  const userId = await getUserId(await createClient());
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const db = createAdminClient();
  await removeIntegration(db, userId, "calendar");
  const { error } = await db.from("calendar_events").delete().eq("user_id", userId);
  if (error) return oops("settings/calendar", error);
  return Response.json({ ok: true });
}
