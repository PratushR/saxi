import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { currentUser } from "@/lib/request-user";
import { createClient, getUserId } from "@/lib/supabase/server";

// One bottom-bar tap timed on the phone (components/tap-timing.ts), kept as a job_runs row "tap-timing" so the
// session in Claude Code can read real phone numbers (2026-11-07: Hive's delay showed on his phones, not in Chrome).
const Timing = z.object({
  to: z.string().max(40),
  from: z.string().max(80),
  route: z.number().min(0).max(60_000),      // tap → the new page's address
  drawn: z.number().min(-1).max(60_000),     // tap → its content on screen (-1: not seen within 4.5 s)
  busy: z.number().min(0).max(60_000),       // main-thread time in long tasks during the 4 s after the tap
  longest: z.number().min(0).max(60_000),
  cores: z.number().nullable(),
  memory: z.number().nullable(),
  ua: z.string().max(200),
});

export async function POST(req: Request) {
  const supabase = await createClient();
  const userId = await getUserId(supabase);
  if (!userId) return Response.json({ error: "Sign in first" }, { status: 401 });
  if (!currentUser()?.owner) return new Response(null, { status: 204 });   // his phone's Hive timings only, not everyone's rows
  const parsed = Timing.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Bad timing" }, { status: 400 });
  const now = new Date().toISOString();
  await createAdminClient().from("job_runs").insert({ user_id: userId, job: "tap-timing", started_at: now, finished_at: now, ok: true, stats: parsed.data });
  return new Response(null, { status: 204 });
}
