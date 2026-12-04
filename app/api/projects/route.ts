import { z } from "zod";
import { createOrReopen } from "@/lib/projects";
import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

const New = z.strictObject({ name: z.string().trim().min(1).max(60) });

/** Every project, open ones first, each with how many open tasks it holds (closing needs none). */
export async function GET() {
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const [projects, open] = await Promise.all([
    supabase.from("projects").select("id, name, status").order("name"),
    supabase.from("items").select("project_id").eq("status", "open").not("project_id", "is", null),
  ]);
  if (projects.error ?? open.error) return oops("projects", projects.error ?? open.error);
  const count = new Map<string, number>();
  for (const i of open.data ?? []) count.set(i.project_id, (count.get(i.project_id) ?? 0) + 1);
  return Response.json({ projects: (projects.data ?? []).map((p) => ({ ...p, open: count.get(p.id) ?? 0 })) });
}

/** A new project (or an old one of the same name, reopened). */
export async function POST(request: Request) {
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const parsed = New.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Bad request" }, { status: 400 });
  try {
    return Response.json({ project: await createOrReopen(supabase, parsed.data.name) });
  } catch (e) {
    return oops("projects", e);
  }
}
