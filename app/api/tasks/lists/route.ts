import { z } from "zod";
import { createOrReopen } from "@/lib/projects";
import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

const List = z.strictObject({ name: z.string().trim().min(1).max(60) });

/** A new list is a new project, so debriefs and the timer can use it too. An existing name is reused. */
export async function POST(request: Request) {
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const parsed = List.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Bad request" }, { status: 400 });
  try {
    const { id, name } = await createOrReopen(supabase, parsed.data.name);
    return Response.json({ list: { id, name } });
  } catch (e) {
    return oops("tasks/lists", e);
  }
}
