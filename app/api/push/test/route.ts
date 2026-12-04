import { oops } from "@/lib/oops";
import { pushTo } from "@/lib/push";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getUserId } from "@/lib/supabase/server";

/** "Send a test": one notification to every device with reminders on; tapping it opens Today. */
export async function POST() {
  const userId = await getUserId(await createClient());
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  try {
    const r = await pushTo(createAdminClient(), userId, { title: "Reminders are on.", body: "This is how Saxi will nudge you.", url: "/time/tasks", tag: "test" }, 600);
    if (r.errors.length) console.error("push/test", r.errors.join(" | "));
    if (!r.sent) return Response.json({ error: r.failed ? "The reminder didn't go through. Turn reminders off and on again." : "No device has reminders on" }, { status: r.failed ? 502 : 409 });
    return Response.json({ sent: r.sent, gone: r.gone, failed: r.failed });
  } catch (e) {
    return oops("push/test", e);
  }
}
