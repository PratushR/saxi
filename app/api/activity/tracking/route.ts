import { z } from "zod";
import { TRACK_ACTIONS } from "@/lib/autotrack/activity";
import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

const Change = z.strictObject({ action: z.enum(TRACK_ACTIONS) });

/**
 * Automatic tracking: pause it for an hour, turn it off or back on, or stop / start reading the screen. The watcher
 * hears it on its next upload; nothing it sends from inside a pause is kept (app/api/activity).
 */
export async function POST(request: Request) {
  const supabase = await createClient();
  const userId = await getUserId(supabase);
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  const parsed = Change.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: `Send { action: ${TRACK_ACTIONS.map((a) => `'${a}'`).join(" | ")} }` }, { status: 400 });
  const { action } = parsed.data;
  if (action === "screen-on" || action === "screen-off") {
    const { error } = await supabase.from("settings").update({ tracking_screen: action === "screen-on" }).eq("user_id", userId);
    if (error) return oops("activity/tracking", error);
    return Response.json({ screen: action === "screen-on" });
  }
  const now = new Date();
  if (action === "on") {
    // The pause ends now, and stays on record as a stretch that ended: the watcher hears about a pause up to a minute
    // late (longer when it's offline), and what it saw in that time must still be dropped when it arrives. Only a
    // pause that is still running is cut short; one already over keeps its own end.
    const { error } = await supabase.from("settings").update({ tracking_paused_until: now.toISOString() })
      .eq("user_id", userId).gt("tracking_paused_until", now.toISOString());
    if (error) return oops("activity/tracking", error);
    return Response.json({ paused_until: null });
  }
  const until = action === "pause" ? new Date(now.getTime() + 3_600_000).toISOString() : "infinity";
  const { error } = await supabase.from("settings")
    .update({ tracking_paused_from: now.toISOString(), tracking_paused_until: until }).eq("user_id", userId);
  if (error) return oops("activity/tracking", error);
  return Response.json({ paused_until: until });
}
